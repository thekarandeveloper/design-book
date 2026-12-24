// Which frames run, which are pictures, and which are nothing at all.
//
// A live frame is a whole application in an iframe: its own framework, its own
// animations, its own socket back to its dev server. One is nothing. Eighty, which is what
// a real repo comes to, is eighty applications at once, and the board goes from quick to
// unusable while you are looking at four of them.
//
// Three tiers, decided from where the board is looking rather than asked of the browser:
//
//   live    running. In view, big enough on screen to be worth it, and one of the few.
//   poster  a picture of the frame. In view but too small to read (zoomed out to see the
//           whole board) or beyond the few that may run. Costs an image, not an application.
//   asleep  nothing. Out of view; it is not in the page at all.
//
// This is how the tools that do this for a living do it. tldraw works out which shapes
// intersect the viewport in page space and renders none of the rest, and keeps the one
// you have selected whatever its place; its set is only handed on when it changes, so what
// reads it is cheap. Figma and Framer draw a low resolution picture of a frame until it
// is big enough to matter. Both are here: the geometry is ours, so there is no observer
// to wait on and nothing to ask the browser about a layer that is being transformed, and
// the picture is the headless browser's, kept on disk.
//
// A frame is woken a half screen early so it is drawn before you reach it, and put to
// sleep a few seconds after you have gone, so panning back and forth never reloads one.
//
// While the board is moving nothing is started. A pinch from the whole board down to one
// screen crosses every zoom in between, and deciding at each of them started a row of
// applications at 30% and threw them away at 40%, which is the stutter you feel in the
// middle of a zoom. So while the hand is on it, a frame may become a picture but never
// starts running, and what was running carries on; the real answer is worked out once
// the board has come to rest.

import { createContext, useContext, useSyncExternalStore } from 'react';

// Zoom at which a frame is worth running. Below it a frame is a thumbnail and a picture
// does the job. A little lower to stay running than to start, so a zoom that sits right at
// the line does not flip it back and forth.
const RUN_AT = 0.3;
const KEEP_RUNNING_AT = 0.26;
// How many may run at once, however many are in view.
const MOST_LIVE = 6;
// Half a screen past the edge: far enough that a frame is drawn before it is reached,
// close enough that a board of a hundred keeps a handful of them awake.
const MARGIN = 0.5;
// A frame that has gone out of view is probably coming back.
const SLEEP_AFTER = 5000;
// How often the tiers are looked at while the board is moving: often enough that a
// picture appears as its frame comes into view, rarely enough to cost nothing.
const WHILE_MOVING = 180;

// Whether the board is being moved right now, for anything that would rather wait until
// it is still: a stand-in page, a picture, a measurement. One board is on a page at a
// time, so this is the page's.
const motion = { moving: false, still: new Set() };
export const boardMoving = () => motion.moving;
export function setBoardMoving(on) {
  if (motion.moving === on) return;
  motion.moving = on;
  if (!on) for (const fn of [...motion.still]) fn();
}
// Told each time the board comes to rest.
export function whenStill(fn) {
  motion.still.add(fn);
  return () => motion.still.delete(fn);
}

export function createSleeper() {
  let frames = [];
  let view = { x: 0, y: 0, k: 1 };
  let size = { w: 1200, h: 800 };
  let keep = new Set();
  let tiers = new Map();
  // In the window itself, not only near it, and how far from its middle: what a frame
  // that is allowed to start something asks, so the ones in front of you go first.
  let seen = new Set();
  let far = new Map();
  let moving = false;
  let lastLook = 0;
  let soon = 0;
  const left = new Map();
  const listeners = new Map();
  let timer = 0;

  const tell = id => { const set = listeners.get(id); if (set) for (const fn of set) fn(); };

  function compute() {
    const now = Date.now();
    const mx = size.w * MARGIN;
    const my = size.h * MARGIN;
    const next = new Map();
    const runnable = [];
    const nextSeen = new Set();
    const nextFar = new Map();
    let again = 0;

    for (const f of frames) {
      const sx = view.x + f.x * view.k;
      const sy = view.y + f.y * view.k;
      const sw = f.width * view.k;
      const sh = f.height * view.k;
      const kept = keep.has(f.id);
      const inView = sx < size.w + mx && sx + sw > -mx && sy < size.h + my && sy + sh > -my;
      const was = tiers.get(f.id) || 'asleep';
      // How far the frame is from the middle of the window, as the nearest point of it:
      // a screen forty thousand pixels tall is in the middle of the window wherever its
      // own middle happens to be.
      const dx = Math.max(sx - size.w / 2, 0, size.w / 2 - (sx + sw));
      const dy = Math.max(sy - size.h / 2, 0, size.h / 2 - (sy + sh));
      if (sx < size.w && sx + sw > 0 && sy < size.h && sy + sh > 0) nextSeen.add(f.id);
      if (inView) nextFar.set(f.id, dx * dx + dy * dy);

      if (!inView && !kept) {
        // Gone out of view: as it was for a few seconds, then nothing.
        if (was !== 'asleep') {
          const since = left.get(f.id) ?? now;
          left.set(f.id, since);
          const wait = SLEEP_AFTER - (now - since);
          if (wait > 0) {
            next.set(f.id, was);
            again = Math.max(again, wait);
            continue;
          }
        }
        left.delete(f.id);
        next.set(f.id, 'asleep');
        continue;
      }
      left.delete(f.id);

      // Drawn by the board itself, in this document: cheap, so it is simply there.
      if (!f.running) { next.set(f.id, 'live'); continue; }

      // Moving: whatever was running carries on and nothing new starts.
      if (moving) { next.set(f.id, was === 'live' ? 'live' : 'poster'); continue; }

      const worth = kept || view.k >= (was === 'live' ? KEEP_RUNNING_AT : RUN_AT);
      if (!worth) { next.set(f.id, 'poster'); continue; }

      runnable.push({ id: f.id, far: kept ? -1 : dx * dx + dy * dy });
    }

    runnable.sort((a, b) => a.far - b.far);
    runnable.forEach((r, i) => next.set(r.id, i < MOST_LIVE ? 'live' : 'poster'));

    const changed = new Set();
    for (const [id, tier] of next) if (tiers.get(id) !== tier) changed.add(id);
    for (const id of tiers.keys()) if (!next.has(id)) changed.add(id);
    for (const id of nextSeen) if (!seen.has(id)) changed.add(id);
    for (const id of seen) if (!nextSeen.has(id)) changed.add(id);
    tiers = next;
    seen = nextSeen;
    far = nextFar;
    for (const id of changed) tell(id);

    clearTimeout(timer);
    if (again) timer = setTimeout(compute, again + 30);
  }

  return {
    // Everything the answer depends on, in one place; anything left out keeps its value.
    update(patch) {
      if (patch.frames) frames = patch.frames;
      if (patch.view) view = patch.view;
      if (patch.size) size = patch.size;
      if (patch.keep) keep = patch.keep;
      compute();
    },
    // Where the board is while it moves. Looked at a few times a second rather than on
    // every drawn frame, and only for pictures: see `moving` above.
    moved(at) {
      view = at;
      moving = true;
      const now = Date.now();
      if (now - lastLook >= WHILE_MOVING) { lastLook = now; compute(); return; }
      if (!soon) soon = setTimeout(() => { soon = 0; lastLook = Date.now(); compute(); }, WHILE_MOVING);
    },
    // At rest: the whole answer, once.
    settled(at) {
      clearTimeout(soon);
      soon = 0;
      if (at) view = at;
      moving = false;
      compute();
    },
    tier: id => tiers.get(id) || 'asleep',
    seen: id => seen.has(id),
    // How far from the middle of the window, squared, or Infinity when not near it.
    far: id => (far.has(id) ? far.get(id) : Infinity),
    // Told only when this one frame's tier changes: a pan that changes nothing for a
    // frame costs that frame nothing.
    subscribe(id, fn) {
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id).add(fn);
      return () => { const set = listeners.get(id); if (set) { set.delete(fn); if (!set.size) listeners.delete(id); } };
    },
    stop() { clearTimeout(timer); clearTimeout(soon); }
  };
}

export const SleeperContext = createContext(null);

export function useTier(id) {
  const sleeper = useContext(SleeperContext);
  return useSyncExternalStore(
    fn => (sleeper ? sleeper.subscribe(id, fn) : () => {}),
    () => (sleeper ? sleeper.tier(id) : 'live')
  );
}

// Whether the frame is in the window itself rather than only near it.
export function useSeen(id) {
  const sleeper = useContext(SleeperContext);
  return useSyncExternalStore(
    fn => (sleeper ? sleeper.subscribe(id, fn) : () => {}),
    () => (sleeper ? sleeper.seen(id) : true)
  );
}

