import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { FRAME_GROUPS } from './frames.js';
import { holdWheel, onEachFrame, wheelStep } from './navigate.js';
import { SleeperContext, createSleeper, setBoardMoving } from './awake.js';
import { usePick, PickLayer, PickBody, PickDialogs, warmAhead } from './Pick.jsx';
import { labelOf } from './pick.js';
import { History } from './History.jsx';
import { Contents } from './Contents.jsx';

// The board: sections, zoom, pan, selection, frames you can move between sections and
// resize.
//
// Frames are rendered directly rather than through a wrapper of our own, so a component
// edit updates every frame at once through hot reload, with no reload of the board.
//
// A frame is not loose on an infinite plane. It belongs to a section, and the section
// lays its frames out in one line, left to right. So a drag means one thing only: put
// this frame in that section, in that order. Nothing can be dropped into a gap where
// nobody will find it again, and the order survives in the .designbook file.
//
// A section is a box around its own frames, with its name on the box's top left corner:
// the shape you can see is the thing you drag into, and two boxes side by side are two
// pieces of work rather than two stripes of one wall.
//
// Selection does two jobs. It is what the inspector acts on, and it is what decides
// where a scroll goes: an unselected frame does not take pointer events at all, so the
// wheel reaches the board and pans it wherever the pointer happens to be. Select a
// frame and that one frame takes the wheel, so you scroll the page inside it. That is
// one rule rather than two, and it is the behaviour of every board tool.

const MIN = 0.05;
const MAX = 4;

// How big a section's name is, in screen pixels, at the zoom the board is at.
//
// It is not one size. A name the same size at every distance is a name that grows as the
// work shrinks: pull back to see the whole board and the words are bigger than the boxes
// they belong to, which is a wall of text with some work behind it. So it comes down with
// the zoom, between a size that still reads and a size that is a heading and not a
// banner. By the square root rather than straight: half the zoom is not half as far away
// to the eye.
const nameSize = k => Math.round(Math.max(10, Math.min(13, 13 * Math.sqrt(k / 0.5))));

// The zoom a name is worth drawing at. Below it the board is shapes: the boxes say where
// one section ends and the next begins, and a name small enough to fit between them at
// that distance is a grey smudge over the work rather than a word. The names come back
// on the way in, and what is on the board meanwhile is in the contents, in the corner.
const READABLE = 0.3;
// And how tall the row it sits in is, which is what the placement measures with.
const nameBar = size => size + 9;

// How wide a name would be drawn, in screen pixels.
//
// A name is only worth drawing where there is room for the whole of it. Cut off at the
// width of its frame it is "Onboarding, invi...", which names nothing and leaves a row
// of broken words across the board; the frame itself is the thing you are looking at,
// and its name comes back as soon as you come in far enough to read it. Measured rather
// than guessed at from the letter count, because a name is proportional text and `W` is
// four times `i`.
//
// Kept once measured. The labels are placed again on every drawn frame of a zoom, and
// measuring eighty names sixty times a second is the same eighty answers every time.
let ruler = null;
const widths = new Map();
function nameWidth(text, size) {
  if (!text) return 0;
  const key = size + '|' + text;
  const had = widths.get(key);
  if (had !== undefined) return had;
  if (!ruler && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    ruler = canvas.getContext ? canvas.getContext('2d') : null;
  }
  let width;
  if (!ruler) width = String(text).length * size * 0.56;
  else {
    ruler.font = `600 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
    width = ruler.measureText(String(text)).width;
  }
  if (widths.size > 4000) widths.clear();
  widths.set(key, width);
  return width;
}

// How long the board must have been still before it counts as at rest: long enough to
// span the gap between two wheel events of one gesture, short enough that the frames you
// stopped at start at once.
const SETTLE_AFTER = 120;
// While moving, the zoom handed to the stylesheet is only written again once it is this
// far from the last one written. Every element in the world inherits it, so each write
// restyles all of them; a stroke a few per cent off its width for the length of a pinch
// is not something anybody sees, and it is exact again the moment the board stops.
const ZOOM_STEP = 0.04;

export function Board({
  frames, bands = [], onResize, onFit, onBezel, onReload, onDrop,
  onAddSection, onRenameSection, onRemoveSection, onMoveSection,
  onSelect, onSection, onRename, onDelete, onCheck, onCopy, onSay, onPosters, onDevice, focus,
  onExportSection, storageKey, empty, arrange = 'across', onArrange, targets
}) {
  // The grid behind the frames. A way of looking at the board rather than part of it, so
  // it is kept per person and per board in the browser: turning your own grid off is not
  // a change to the work and must not turn up in anybody's diff.
  const [grid, setGrid] = useState(() => {
    try { return localStorage.getItem('st-grid:' + storageKey) === 'on'; } catch (_) { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('st-grid:' + storageKey, grid ? 'on' : 'off'); } catch (_) {}
  }, [grid, storageKey]);

  const boardRef = useRef(null);
  const worldRef = useRef(null);
  const pickWorldRef = useRef(null);
  // The pointer has been on a frame long enough that it is probably about to be chosen.
  const warming = useRef(0);
  const [startView] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('st-view:' + storageKey) || 'null');
      if (saved && typeof saved.k === 'number') return saved;
    } catch (_) {}
    return { x: 48, y: 24, k: 0.5 };
  });
  const [panning, setPanning] = useState(false);

  // Where the board really is, between one drawn frame and the next.
  //
  // Moving used to be React state, so a trackpad's hundred events a second were a
  // hundred renders of everything on the board. Then it was React state set once a
  // frame, which was still a render of the whole board sixty times a second for a move
  // that changes nothing on it but where one layer is drawn. Now nothing in React hears
  // about a move at all: the layer's transform is written here, the labels move
  // themselves (see Labels), and the board renders only for what really changes.
  const live = useRef(startView);
  // Which frames run, which are a picture, which are nothing: worked out from where the
  // board is looking once it has come to rest, and handed on only where it changed.
  const sleeper = useRef(null);
  if (!sleeper.current) sleeper.current = createSleeper();
  // Whoever draws something from where the board is, told on every drawn frame.
  const watchers = useRef(new Set());
  const camera = useMemo(() => ({
    live,
    watch(fn) { watchers.current.add(fn); return () => watchers.current.delete(fn); }
  }), []);
  const moving = useRef(false);
  const settleTimer = useRef(0);
  const zoomWritten = useRef(NaN);
  const boardRect = useRef(null);

  // The zoom as the stylesheet reads it: --k for what is sized against it, --zoom for
  // what stays one pixel thick however far in or out the board is.
  const writeZoom = useCallback(k => {
    zoomWritten.current = k;
    const el = worldRef.current;
    if (el) {
      el.style.setProperty('--k', String(Math.max(0.2, Math.min(1, k))));
      el.style.setProperty('--zoom', String(k));
    }
    const over = pickWorldRef.current;
    if (over) over.style.setProperty('--zoom', String(k));
  }, []);

  const paint = useCallback(() => {
    const at = live.current;
    const t = `translate3d(${at.x}px, ${at.y}px, 0) scale(${at.k})`;
    const el = worldRef.current;
    if (el) el.style.transform = t;
    // What is drawn over the chosen frame moves exactly as the world does.
    const over = pickWorldRef.current;
    if (over) over.style.transform = t;
    const was = zoomWritten.current;
    if (!moving.current || !(Math.abs(at.k / was - 1) < ZOOM_STEP)) writeZoom(at.k);
    for (const fn of watchers.current) fn(at, !moving.current);
  }, [writeZoom]);

  // At rest: the exact zoom, the frames that should run, the labels placed exactly, and
  // where the board is written down for next time.
  const settle = useCallback(() => {
    settleTimer.current = 0;
    if (!moving.current) return;
    moving.current = false;
    const at = live.current;
    if (boardRef.current) boardRef.current.classList.remove('is-moving');
    setBoardMoving(false);
    writeZoom(at.k);
    sleeper.current.settled(at);
    for (const fn of watchers.current) fn(at, true);
    // Writing to storage is synchronous, so it waits for the board to stop rather than
    // happening sixty times a second for an answer nobody reads until the window opens.
    try { localStorage.setItem('st-view:' + storageKey, JSON.stringify(at)); } catch (_) {}
  }, [writeZoom, storageKey]);

  // One drawn frame of movement: the layer, the labels, and the clock that says when it
  // has stopped. The class on the board is what turns off what is expensive to draw while
  // it moves (shell.css, "while the board moves").
  const frameOfMotion = useCallback(() => {
    if (!moving.current) {
      moving.current = true;
      if (boardRef.current) boardRef.current.classList.add('is-moving');
      setBoardMoving(true);
    }
    paint();
    sleeper.current.moved(live.current);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(settle, SETTLE_AFTER);
  }, [paint, settle]);

  const beat = useRef(null);
  const motionRef = useRef(frameOfMotion);
  motionRef.current = frameOfMotion;
  if (!beat.current) beat.current = onEachFrame(() => motionRef.current());

  // Every move goes through here: a whole new place, or a change to the one it is at.
  // Drawn on the next frame, or in this one when the caller is already inside a frame.
  const move = useCallback((next, now) => {
    const was = live.current;
    const to = typeof next === 'function' ? next(was) : next;
    const k = Math.min(MAX, Math.max(MIN, to.k === undefined ? was.k : to.k));
    const x = to.x === undefined ? was.x : to.x;
    const y = to.y === undefined ? was.y : to.y;
    if (x === was.x && y === was.y && k === was.k) return;
    live.current = { x, y, k };
    if (now) { beat.current.stop(); motionRef.current(); }
    else beat.current.ask();
  }, []);

  // The first draw, and the last one: the layer is written to directly, so it has to be
  // given its place when it appears, and the beat stopped when it goes.
  useEffect(() => {
    paint();
    return () => {
      if (beat.current) beat.current.stop();
      if (sleeper.current) sleeper.current.stop();
      clearTimeout(settleTimer.current);
      setBoardMoving(false);
    };
  }, [paint]);
  const [selected, setSelected] = useState('');
  const [drag, setDrag] = useState(null);
  const [menu, setMenu] = useState(null);        // the right click menu: what, and where
  // The frame you have gone inside.
  //
  // A frame is a page running in an iframe, and an iframe takes the pointer or it does
  // not: there is no half. While it has the pointer, every click, every scroll and the
  // right button belong to that page and the board never hears them. So going inside is
  // something you do on purpose, by double-clicking, and Escape comes back out. Choosing
  // a frame still gives you its panel, its menu and its handles.
  const [inside, setInside] = useState('');
  const [renaming, setRenaming] = useState('');   // a section's name, being typed
  // The section that is chosen, which is where a new frame goes.
  //
  // Choosing a frame chooses the section it is in, because that is the one you are
  // working in; a section's own name can be pressed to choose it without choosing any
  // frame, which is how you say where the next frame goes before there is one to put it
  // beside. Nothing chosen means the last section, where new work went before this.
  const [chosenBand, setChosenBand] = useState('');
  // The section somebody picked themselves, which is the only one drawn as selected. A
  // frame carries its section along as where new work goes, but picking a frame is not
  // picking the section round it.
  const [pickedBand, setPickedBand] = useState('');
  const [naming, setNaming] = useState('');       // a frame's name, being typed
  const [size, setSize] = useState({ w: 1200, h: 800 });
  const [settling, setSettling] = useState(false);

  // The labels are placed in the viewport, so the viewport's size is part of placing them.
  //
  // Where the board sits in the window is kept as well. Zooming around the pointer needs
  // it on every drawn frame, and asking the browser in the middle of a gesture, right
  // after the layer was moved, is a layout forced in the one place it costs the most.
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const read = () => {
      boardRect.current = el.getBoundingClientRect();
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize(was => (was.w === w && was.h === h ? was : { w, h }));
    };
    read();
    window.addEventListener('resize', read);
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', read);
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => { ro.disconnect(); window.removeEventListener('resize', read); };
  }, []);
  const rectOf = () => boardRect.current
    || (boardRef.current ? (boardRect.current = boardRef.current.getBoundingClientRect()) : { left: 0, top: 0, width: size.w, height: size.h });

  const frame = frames.find(f => f.id === selected) || null;

  // What the wheel handler needs to know without being rebuilt for it.
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // Frames of another origin whose page has been scrolled, so where it is now is unknown.
  const [scrolled, setScrolled] = useState(() => new Set());
  const nonces = useRef({});
  useEffect(() => {
    // A frame that loaded its page again is at the top again.
    let changed = false;
    const next = new Set(scrolled);
    for (const f of frames) {
      if (nonces.current[f.id] !== undefined && nonces.current[f.id] !== f.nonce && next.delete(f.id)) changed = true;
      nonces.current[f.id] = f.nonce;
    }
    if (changed) setScrolled(next);
  }, [frames]);

  // Choosing elements inside the frame that is chosen: its map, what is under the pointer,
  // what is picked, and what can be done with it.
  const pick = usePick({
    frame,
    inside: !!frame && inside === frame.id,
    scrolled: !!frame && scrolled.has(frame.id),
    say: onSay || (() => {}),
    onReload,
    onFit,
    onBezel,
    targets: frame && targets ? targets[(bands.find(b => (b.frames || []).includes(frame.id)) || {}).id] || targets[''] : ''
  });
  const pickRef = useRef(pick);
  pickRef.current = pick;

  // What the sleeper decides from: where every frame is and how big, how big the window
  // is, and the frame that is chosen, which stays awake wherever it ends up.
  const shape = frames.map(f => `${f.id}:${f.x},${f.y},${f.width},${f.height},${f.running ? 1 : 0}`).join('|');
  useEffect(() => {
    sleeper.current.update({
      frames: frames.map(f => ({ id: f.id, x: f.x, y: f.y, width: f.width, height: f.height, running: !!f.running })),
      size,
      keep: new Set(selected ? [selected] : []),
      view: live.current
    });
  }, [shape, size, selected]);

  // Selecting is the board's own business, but what is selected decides where the next
  // frame goes, so it is said out loud.
  const select = useCallback(id => {
    setSelected(id);
    if (id) setPickedBand('');
    if (onSelect) onSelect(id);
  }, [onSelect]);

  // Whichever was chosen last: a frame carries its own section with it.
  useEffect(() => {
    const f = frames.find(x => x.id === selected);
    if (f && f.section && f.section !== chosenBand) setChosenBand(f.section);
  }, [selected, frames]);

  useEffect(() => { if (onSection) onSection(chosenBand); }, [chosenBand, onSection]);

  // When the line changes, because a frame was deleted or moved or made, the rest of it
  // slides to where it now belongs rather than jumping. Only then: panning and zooming
  // must stay exactly as fast as the hand moving them.
  const where = frames.map(f => `${f.id}:${f.x},${f.y}`).join('|');
  useEffect(() => {
    if (drag) return;
    setSettling(true);
    const done = setTimeout(() => setSettling(false), 380);
    return () => clearTimeout(done);
  }, [where]);

  // A frame that has gone away cannot stay selected.
  useEffect(() => {
    if (selected && !frames.some(f => f.id === selected)) setSelected('');
  }, [frames, selected]);

  // Where a drop would land. Sections are bands down the board, so the pointer's y picks
  // the section and its x picks the place in that section's line.
  const lanes = useMemo(() => {
    const out = new Map();
    for (const band of bands) out.set(band.id, { band, frames: [] });
    for (const f of frames) {
      const lane = out.get(f.section);
      if (lane) lane.frames.push(f);
    }
    for (const lane of out.values()) lane.frames.sort((a, b) => a.x - b.x);
    return out;
  }, [bands, frames]);

  const targetAt = useCallback((world, movingId) => {
    if (!bands.length) return null;
    // Inside a box, in both directions: sections can sit side by side as well as one
    // under another, so the height alone no longer says which one.
    let band = bands.find(b => world.y >= b.y && world.y <= b.y + b.height && world.x >= b.x && world.x <= b.x + b.width);
    if (!band) {
      // Outside every box, or in the air between two: the nearest one, so a drop always
      // lands somewhere a person can find again.
      band = bands.reduce((best, b) => {
        const dx = Math.max(0, b.x - world.x, world.x - (b.x + b.width));
        const dy = Math.max(0, b.y - world.y, world.y - (b.y + b.height));
        const d = Math.hypot(dx, dy);
        return !best || d < best.d ? { b, d } : best;
      }, null).b;
    }
    const lane = lanes.get(band.id);
    const line = (lane ? lane.frames : []).filter(f => f.id !== movingId);
    let index = line.length;
    for (let i = 0; i < line.length; i++) {
      if (world.x < line[i].x + line[i].width / 2) { index = i; break; }
    }
    // The place the frame would take, as a place and not as a line: where it would
    // stand in that box's row, at the size it would be. The gap is read off the row
    // itself, so the slot sits exactly where the frame will after the board settles.
    const inset = band.inset || 0;
    const gap = line.length > 1 ? Math.max(24, line[1].x - (line[0].x + line[0].width)) : 88;
    const moving = frames.find(f => f.id === movingId);
    const width = moving ? moving.width : 480;
    const slotX = index < line.length
      ? line[index].x
      : line.length ? line[line.length - 1].x + line[line.length - 1].width + gap
        : band.x + inset;
    const room = Math.max(200, band.height - inset * 2);
    return {
      section: band.id,
      index,
      slotX,
      slotY: band.y + inset,
      slotWidth: width,
      slotHeight: moving ? Math.min(moving.height, room) : room
    };
  }, [bands, lanes, frames]);

  const zoomAt = useCallback((clientX, clientY, factor, now) => {
    const rect = rectOf();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    move(v => {
      const k = Math.min(MAX, Math.max(MIN, v.k * factor));
      if (k === v.k) return v;
      return { k, x: px - (px - v.x) * (k / v.k), y: py - (py - v.y) * (k / v.k) };
    }, now);
  }, [move]);

  const centre = factor => {
    const r = rectOf();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  };

  const fit = useCallback((only) => {
    const list = only ? frames.filter(f => f.id === only) : frames;
    if (!list.length) return move({ x: 48, y: 24, k: 0.5 });
    const box = list.reduce((acc, f) => ({
      minX: Math.min(acc.minX, f.x),
      minY: Math.min(acc.minY, f.y),
      maxX: Math.max(acc.maxX, f.x + f.width),
      maxY: Math.max(acc.maxY, f.y + (f.height || 600) + 22)
    }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

    // The sections too, not only the frames in them.
    //
    // A band starts well to the left of its first frame, because that is where its name
    // sits. Fitting the frames alone put the left edge of the window through the middle
    // of every section's name, so "fit everything" showed everything except what each
    // part of it was called.
    if (!only) {
      for (const b of bands) {
        box.minX = Math.min(box.minX, b.x);
        box.minY = Math.min(box.minY, b.y);
        box.maxX = Math.max(box.maxX, b.x + b.width);
        box.maxY = Math.max(box.maxY, b.y + b.height);
      }
    }

    const rect = rectOf();
    const pad = 56;
    // Everything on the board, however far out that is. A board with one very tall
    // screen on it fits at a few percent, and that is the right answer: it is the whole
    // board, which is what fitting means.
    const k = Math.min(MAX, Math.max(MIN, Math.min(
      (rect.width - pad * 2) / Math.max(1, box.maxX - box.minX),
      (rect.height - pad * 2) / Math.max(1, box.maxY - box.minY)
    )));
    move({
      k,
      x: pad - box.minX * k + (rect.width - pad * 2 - (box.maxX - box.minX) * k) / 2,
      y: pad - box.minY * k
    });
  }, [frames, bands, move]);

  // Bring one whole section into the window, box and all. The frames in it are a line
  // that can be wider than any window, so this is the one view of a section there is:
  // all of it, as small as it has to be.
  const fitBand = useCallback(id => {
    const band = bands.find(b => b.id === id);
    if (!band || !boardRef.current) return;
    const rect = rectOf();
    const pad = 56;
    const k = Math.min(MAX, Math.max(MIN, Math.min(
      (rect.width - pad * 2) / Math.max(1, band.width),
      (rect.height - pad * 2) / Math.max(1, band.height)
    )));
    move({
      k,
      x: rect.width / 2 - (band.x + band.width / 2) * k,
      y: pad - band.y * k
    });
    setChosenBand(id);
    setPickedBand(id);
  }, [bands, move]);

  // Bring one frame into the middle of the window, at a zoom it fits in. A frame that
  // has just been made is no use at the far right of a line nobody has scrolled to.
  const centreOn = useCallback(id => {
    const f = frames.find(x => x.id === id);
    if (!f || !boardRef.current) return;
    const rect = rectOf();
    const pad = 64;
    // By its width rather than its whole height. A screen showing its full content can be
    // forty thousand pixels tall, and fitting that would draw it as a hairline: across is
    // what tells you which screen this is, and down is what scrolling is for.
    // Never past life size: a small frame blown up to fill the window is not a truer
    // view of it, it is a bigger one.
    const k = Math.min(1, Math.max(MIN, (rect.width - pad * 2) / Math.max(1, f.width)));
    const fits = f.height * k < rect.height - pad * 2;
    move({
      k,
      x: rect.width / 2 - (f.x + f.width / 2) * k,
      // In the middle when the whole of it fits, at its own top when it does not.
      y: fits ? rect.height / 2 - (f.y + f.height / 2) * k : pad - f.y * k
    });
  }, [frames, move]);

  // A frame the board is asked to show: selected, and brought into the middle.
  const asked = useRef('');
  useEffect(() => {
    if (!focus || focus === asked.current) return;
    if (!frames.some(f => f.id === focus)) return;
    asked.current = focus;
    select(focus);
    centreOn(focus);
  }, [focus, frames, select, centreOn]);

  // The editor's sidebar lists every frame and section, and pressing one there brings it
  // here. It asks every time, so pressing the same line twice comes back to it after the
  // board has been moved away, which the `focus` above, remembered once, would not.
  useEffect(() => {
    const on = ev => {
      const m = ev.data;
      if (!m || typeof m !== 'object' || typeof m.id !== 'string') return;
      if (m.type === 'focusFrame' && frames.some(f => f.id === m.id)) {
        asked.current = m.id;
        select(m.id);
        centreOn(m.id);
      }
      if (m.type === 'focusSection') fitBand(m.id);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [frames, select, centreOn, fitBand]);

  // Bound by hand: React's onWheel is passive, so it cannot preventDefault and the page
  // would scroll instead of the board moving. An event that started inside a selected
  // frame never reaches here, which is exactly how scrolling inside one works.
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    // A swipe, a notch and a pinch all arrive as a wheel event and mean different
    // things. What each one means is worked out in one place, against the numbers Figma
    // actually uses, and the movement is gathered up and applied once a frame.
    const held = holdWheel();
    const gathered = { dx: 0, dy: 0, scale: 1, x: 0, y: 0, zooming: false };
    // Applied and drawn in the same frame the events were gathered for. Handing the move
    // on to be drawn on the frame after put every wheel a frame behind the hand.
    const apply = () => {
      if (gathered.zooming) zoomAt(gathered.x, gathered.y, gathered.scale, true);
      else move(v => ({ ...v, x: v.x - gathered.dx, y: v.y - gathered.dy }), true);
      gathered.dx = 0;
      gathered.dy = 0;
      gathered.scale = 1;
      gathered.zooming = false;
    };
    const wheelBeat = onEachFrame(apply);

    // The wheel, over the frame you have chosen, scrolls the page inside it.
    //
    // A page that has somewhere to scroll takes the wheel once it is chosen, which is what
    // choosing it is for; a page that has nowhere to go leaves the wheel to the board, or
    // the board would stop moving whenever the pointer crossed it. A pinch is always the
    // board's: it is a zoom, and zooming is never a scroll.
    //
    // A page on this origin is scrolled directly. A page on another, which is any live
    // route, cannot be reached from here at all, so for a moment the frame is given the
    // pointer and the wheel goes to it as it would to any page. Where that page is
    // afterwards is not something the board can know, and it says so.
    let handBack = 0;
    const scrollInside = ev => {
      if (ev.ctrlKey || ev.metaKey) return false;
      const node = ev.target.closest && ev.target.closest('.st-frame');
      if (!node || node.getAttribute('data-id') !== selectedRef.current) return false;
      const f = framesRef.current.find(x => x.id === selectedRef.current);
      // The frame itself, and the layer drawn over it, are two elements: the page is in
      // one and the pointer is on the other.
      const real = el.querySelector(`.st-world > .st-frame[data-id="${CSS.escape(selectedRef.current)}"]`);
      const over = el.querySelector('.st-pick');
      const iframe = f && f.scrolls && real ? real.querySelector('iframe') : null;
      if (!iframe) return false;
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 800 : 1;
      try {
        const view = iframe.contentWindow;
        void view.document;           // throws when the page is another origin
        // The thing that scrolls is the screen inside the device, not the window.
        //
        // A page behind glass is a box of exactly the screen's size with `overflow-y:
        // auto`, and the document around it is exactly the frame: the window has two or
        // three pixels of slack and nothing more. Scrolling the window moved a page by
        // two pixels for a whole turn of the wheel, which reads as not scrolling at all.
        const screen = view.document.querySelector('[data-scrolls]');
        const target = screen || view;

        // A page with nowhere left to go leaves the wheel to the board.
        //
        // The paragraph above promised this and the code never did it. Once a frame was
        // chosen it swallowed every notch: at the bottom of a page, and on any page with
        // nothing to scroll at all, the wheel did nothing whatsoever. Not a scroll, not a
        // pan, not a zoom. The only way to move the board again was to deselect the
        // frame, which nobody would guess.
        //
        // It bites hardest on a frame that has only just appeared, because a page whose
        // height has not been measured yet counts as scrolling, so this is the state
        // every frame passes through.
        const box = target === view ? view.document.scrollingElement : target;
        const room = box ? box.scrollHeight - box.clientHeight : 0;
        const down = ev.deltaY * unit;
        const across = ev.deltaX * unit;
        const stuck = !box
          || room <= 1
          || (down < 0 && box.scrollTop <= 0)
          || (down > 0 && box.scrollTop >= room - 1);
        // Sideways counts as somewhere to go, so a wide page still takes the wheel.
        const sideways = box && across && box.scrollWidth - box.clientWidth > 1;
        if (stuck && !sideways) return false;

        target.scrollBy({ left: across, top: down, behavior: 'instant' });
        return true;
      } catch (_) {}
      real.classList.add('is-scrolling');
      if (over) over.classList.add('is-scrolling');
      clearTimeout(handBack);
      handBack = setTimeout(() => {
        real.classList.remove('is-scrolling');
        if (over) over.classList.remove('is-scrolling');
      }, 500);
      setScrolled(was => (was.has(f.id) ? was : new Set(was).add(f.id)));
      return true;
    };

    const onWheel = ev => {
      // A list of the board's own that scrolls is not the board. The contents in the
      // corner is inside the board element, so its wheel arrives here too, and the board
      // was moving under a list somebody was reading down.
      if (ev.target.closest && ev.target.closest('.st-scrolls')) return;
      // Mid-gesture the wheel stays the board's wherever the pointer has got to: a pan
      // that crosses the chosen frame must not turn into a scroll of the page inside it.
      if (!moving.current && scrollInside(ev)) return;
      ev.preventDefault();
      const step = wheelStep(ev, held);
      if (step.kind === 'zoom') {
        gathered.zooming = true;
        gathered.scale *= step.scale;
        gathered.x = ev.clientX;
        gathered.y = ev.clientY;
      } else {
        gathered.dx += step.dx;
        gathered.dy += step.dy;
      }
      wheelBeat.ask();
    };
    // The right button, caught twice.
    //
    // Inside an editor's panel the board is a page inside a page, and the editor can take
    // the contextmenu event before this ever sees it. The press of the right button comes
    // first and reaches the page either way, so that is what opens the menu; the
    // contextmenu event, if it arrives at all, only refuses the editor's own menu.
    const frameUnder = target => {
      const node = target && target.closest && target.closest('.st-frame');
      if (!node) return null;
      return framesRef.current.find(frame => frame.id === node.getAttribute('data-id')) || null;
    };

    const onRightDown = ev => {
      if (ev.button !== 2) return;
      const f = frameUnder(ev.target);
      if (!f) return;
      ev.preventDefault();
      ev.stopPropagation();
      select(f.id);
      // Over the layer drawn on the chosen frame, the menu is about the element under
      // the pointer, which the right button also chooses.
      const layer = ev.target.closest && ev.target.closest('.st-pick');
      const element = layer && pickRef.current.live ? pickRef.current.rightDown(layer, ev) : null;
      setMenu({ frame: f, x: ev.clientX, y: ev.clientY, element });
    };
    const onMenu = ev => {
      if (!frameUnder(ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    el.addEventListener('pointerdown', onRightDown, true);
    el.addEventListener('mousedown', onRightDown, true);
    el.addEventListener('contextmenu', onMenu, true);

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      wheelBeat.stop();
      clearTimeout(handBack);
      el.removeEventListener('pointerdown', onRightDown, true);
      el.removeEventListener('mousedown', onRightDown, true);
      el.removeEventListener('contextmenu', onMenu, true);
      el.removeEventListener('wheel', onWheel);
    };
  }, [zoomAt, move, select]);

  useEffect(() => {
    const onKey = ev => {
      if (ev.target.matches('input, textarea, [contenteditable]')) return;
      // What is chosen inside the frame comes first: Escape lets go of that before it lets
      // go of the frame, and the arrows walk the tree.
      if (pickRef.current.key(ev)) return;
      if (ev.key === 'Escape') {
        setMenu(null);
        // Out of the frame first, because that is what Escape means while you are in one.
        if (inside) setInside('');
        else { select(''); setRenaming(''); }
      }
      else if ((ev.key === 'Delete' || ev.key === 'Backspace') && selected && onDelete) {
        ev.preventDefault();
        onDelete(selected);
      }
      else if (ev.key === '1') fit();
      else if (ev.key === '2' && selected) fit(selected);
      else if (ev.key === '0') move(v => ({ ...v, k: 1 }));
      else if (ev.key === '+' || ev.key === '=') centre(1.2);
      else if (ev.key === '-') centre(1 / 1.2);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fit, selected, inside, onDelete, move]);

  // The section under a point on the window: the box a press in the empty space between
  // frames lands in.
  const bandAt = ev => {
    const el = boardRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const at = live.current;
    const x = (ev.clientX - r.left - at.x) / at.k;
    const y = (ev.clientY - r.top - at.y) / at.k;
    return bands.find(b => b.chrome && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) || null;
  };

  // Right click on a section, its name or the space inside its box: what can be done with
  // the whole of it. Over a frame, the frame's own menu has already answered.
  const sectionMenu = (ev, band) => {
    if (!band) return;
    ev.preventDefault();
    ev.stopPropagation();
    setChosenBand(band.id);
    setPickedBand(band.id);
    setMenu({ section: band, x: ev.clientX, y: ev.clientY });
  };

  const startPan = ev => {
    if (ev.button !== 0 && ev.button !== 1) return;
    setMenu(null);
    setInside('');
    if (ev.target.closest('.st-frame-bar, .st-handle, .st-inspector, .st-band-bar')) return;
    // Selecting a frame is selecting a frame, and nothing else.
    //
    // Pressing on one used to start a pan as well, so the smallest movement while
    // clicking slid the whole board under the thing you were pointing at. The middle
    // button still pans from anywhere, which is how you pan without leaving a frame.
    if (ev.button !== 1 && ev.target.closest('.st-frame')) return;
    // A press on the board itself, rather than on a frame, clears the selection. Inside a
    // section's box it chooses that section; outside every box it lets go of it.
    select('');
    if (ev.button === 0) {
      const band = bandAt(ev);
      setChosenBand(band ? band.id : '');
      setPickedBand(band ? band.id : '');
    }
    if (ev.altKey) return;

    const startX = ev.clientX;
    const startY = ev.clientY;
    const from = live.current;
    setPanning(true);
    const drag = e => move({ ...from, x: from.x + (e.clientX - startX), y: from.y + (e.clientY - startY) });
    const up = () => {
      setPanning(false);
      window.removeEventListener('pointermove', drag);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', drag);
    window.addEventListener('pointerup', up);
  };

  const world = e => {
    const rect = rectOf();
    const view = live.current;
    return {
      x: (e.clientX - rect.left - view.x) / view.k,
      y: (e.clientY - rect.top - view.y) / view.k
    };
  };

  const startDrag = (ev, f) => {
    ev.stopPropagation();
    select(f.id);
    const startX = ev.clientX;
    const startY = ev.clientY;
    // A click is not a drag. Without this, selecting a frame would reorder the section
    // it is already in every time it is touched.
    let moved = false;
    const move = e => {
      if (!moved && Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) < 6) return;
      moved = true;
      const k = live.current.k;
      setDrag({
        id: f.id,
        dx: (e.clientX - startX) / k,
        dy: (e.clientY - startY) / k,
        target: targetAt(world(e), f.id)
      });
    };
    const up = e => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const landed = moved ? targetAt(world(e), f.id) : null;
      setDrag(null);
      if (!landed || !onDrop) return;
      // Dropping a frame back where it already was is not a move. Without this a nudge
      // rewrites the board file and every frame after it shuffles along for nothing.
      const line = (lanes.get(f.section) || { frames: [] }).frames;
      const from = line.findIndex(x => x.id === f.id);
      if (landed.section === f.section && landed.index === from) return;
      onDrop(f.id, landed.section, landed.index);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (ev, f, axis) => {
    ev.stopPropagation();
    ev.preventDefault();
    const startX = ev.clientX;
    const startY = ev.clientY;
    const w0 = f.width;
    const h0 = f.height;
    const view = live.current;
    const next = e => ({
      width: axis === 'y' ? w0 : Math.max(200, Math.round(w0 + (e.clientX - startX) / view.k)),
      height: axis === 'x' ? h0 : Math.max(200, Math.round(h0 + (e.clientY - startY) / view.k))
    });
    const move = e => { const n = next(e); onResize(f.id, n.width, n.height, false); };
    const up = e => {
      const n = next(e);
      // Dragged to a size: that is a size somebody chose, so the frame stops fitting.
      onResize(f.id, n.width, n.height, true, false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // What the frames and the labels call, read when they are pressed rather than handed
  // to them, so a handler that is a new function on every render does not render every
  // frame and every label again with it.
  const act = useRef({});
  act.current = {
    select, centreOn, startResize, startDrag, sectionMenu, setInside, setMenu,
    setChosenBand, setPickedBand, setRenaming, setNaming, warming,
    onRenameSection, onMoveSection, onRemoveSection, onRename
  };

  const worldInside = useMemo(() => (
    <>
      {bands.filter(band => band.chrome).map(band => (
        <div
          key={band.id}
          className={'st-section'
            + (band.id === pickedBand ? ' is-chosen' : '')
            + (drag?.target?.section === band.id ? ' is-target' : '')}
          style={{ left: band.x, top: band.y, width: band.width, height: band.height }}
        />
      ))}

      {drag?.target ? (
        <div
          className="st-slot"
          style={{
            left: drag.target.slotX,
            top: drag.target.slotY,
            width: drag.target.slotWidth,
            height: drag.target.slotHeight
          }}
        >
          <b>Place here</b>
        </div>
      ) : null}

      {frames.map(f => (
        <FrameBox
          key={f.id}
          f={f}
          selected={f.id === selected}
          inside={f.id === inside}
          dx={drag?.id === f.id ? drag.dx : null}
          dy={drag?.id === f.id ? drag.dy : null}
          act={act}
        />
      ))}
    </>
  ), [frames, bands, drag, selected, pickedBand, inside]);

  return (
    <SleeperContext.Provider value={sleeper.current}>
    <div
      ref={boardRef}
      className={'st-board' + (panning ? ' is-panning' : '') + (drag ? ' is-dragging' : '') + (grid ? ' is-ruled' : '')}
      onPointerDown={startPan}
      onContextMenu={ev => {
        if (ev.target.closest('.st-frame, .st-context')) return;
        const band = bandAt(ev);
        if (band) sectionMenu(ev, band);
        else ev.preventDefault();
      }}
    >
      {/* --k is the zoom, as a number the stylesheet can divide by: a title and the
          buttons beside it are sized against it, so they stay the same size on screen
          however far out the board is. Below 20% they stop growing, or a label would
          cover the thing it names. */}
      <div ref={worldRef} className={'st-world' + (settling ? ' is-settling' : '')}>
        {worldInside}
      </div>

      {/* What is drawn over the chosen frame: its elements, outlined as the pointer
          crosses them. A layer of its own that moves as the world does, so choosing an
          element redraws that layer and not every frame on the board. */}
      <div ref={pickWorldRef} className="st-world st-world--pick">
        {frame && pick.live && !drag && !frame.blocked ? (
          <PickLayer pick={pick} frame={frame} onEnter={() => setInside(frame.id)} />
        ) : null}
      </div>

      {/* Labels live over the board, not in it.
          A label drawn inside the world is drawn at the world's scale, so at 30% it is
          unreadable and anything that grows it back collides with the label above. Here
          they are placed by converting world coordinates to the screen, so a title is
          the same size at any zoom: a section's name sits on the top left corner of its
          own box, and a frame's name is held below it, inside that box.
          How much a label says depends on how far out the board is: below the zoom a
          name can be read at, the board is shapes and nothing else, names and sections
          alike; a frame's name comes back at 30%, its size and its file at 45%, and the
          one you are working on says everything at any distance. */}
      <Labels
        camera={camera}
        size={size}
        bands={bands}
        frames={frames}
        selected={selected}
        drag={drag}
        pickedBand={pickedBand}
        renaming={renaming}
        naming={naming}
        settling={settling}
        canMove={!!onMoveSection}
        act={act}
      />

      {!frames.length && !bands.length ? <div className="st-empty">{empty}</div> : null}


      <PickDialogs pick={pick} />

      {menu ? (
        <Menu
          pick={pick}
          at={menu}
          onClose={() => setMenu(null)}
          onReload={onReload}
          onCheck={onCheck}
          onFit={onFit}
          onBezel={onBezel}
          onRename={id => { setMenu(null); setNaming(id); }}
          onDelete={onDelete}
          section={menu.section ? {
            fit: () => fitBand(menu.section.id),
            arrange,
            setArrange: onArrange,
            rename: () => setRenaming(menu.section.id),
            exportAs: kind => onExportSection && onExportSection(menu.section, kind),
            copyNames: () => {
              const names = frames.filter(f => f.section === menu.section.id).map(f => f.title).join('\n');
              if (onCopy) onCopy('', names + '\n');
            }
          } : null}
        />
      ) : null}

      {/* Everything on the board, on the screen at once.
          The one thing about the view that is worth a button of its own: zoom and pan
          are the wheel and the drag, and this is the way back from them when you have
          gone somewhere and lost the rest of the work. */}
      <button
        className="st-fit"
        title="Fit everything (1)"
        aria-label="Fit everything"
        onPointerDown={e => e.stopPropagation()}
        onClick={() => fit()}
      >
        <FitIcon />
      </button>

      {/* The same board as a list, in the corner beside the way back out of it: the
          sections in order, the frames in each, and a box that searches both their names
          and what is written inside them. Pressing a line takes the board to it. */}
      <Contents
        bands={bands}
        frames={frames}
        selected={selected}
        onPick={id => { select(id); centreOn(id); }}
        onPickSection={fitBand}
      />

      {/* The board's own menu, bottom right, there whether or not anything is chosen.
          Everything in here is about the whole board rather than one frame: the grid
          behind it, whether the devices are drawn, and what it has saved. */}
      <BoardMenu
        grid={grid}
        onGrid={() => setGrid(on => !on)}
        framed={frames.filter(f => f.band)}
        onBezel={onBezel}
        onPosters={onPosters}
        onDevice={onDevice}
        chosen={frame}
        bands={bands}
        frames={frames}
      />

      {/* What you can do to the frame you have chosen, along the bottom.
          Doing used to be mixed into the panel on the right, in a wrapping row that
          changed shape with the frame, so the same button was never twice in the same
          place. Here it is one row, in the middle, and it is only there when something
          is chosen. */}
      {frame ? (
        <SelectionBar
          frame={frame}
          pick={pick}
          storageKey={storageKey}
          onResize={(w, h) => onResize(frame.id, w, h, true, false)}
          onCopy={onCopy}
          onReload={onReload ? () => onReload(frame.id) : null}
          onCheck={onCheck ? () => onCheck(frame.id) : null}
          onFit={onFit && !frame.band ? () => onFit(frame) : null}
          onBezel={onBezel && frame.band ? () => onBezel(frame.id, frame.bezel === false) : null}
          onDelete={frame.canDelete && onDelete ? () => onDelete(frame.id) : null}
        />
      ) : null}
    </div>
    </SleeperContext.Provider>
  );
}


// The names over the board: each section's and each frame's, in screen pixels.
//
// They are their own component so that moving the board does not render the board. A pan
// moves the whole layer they sit in, the same way the world is moved, and they are only
// placed again when the zoom changes, when the layer has slid a third of a window from
// where they were placed (they are placed that far past every edge while it moves, so
// nothing is missing on the way), or once the board has come to rest. A zoom places them
// in the same frame the world is drawn in, so a name never trails the thing it names.
const Labels = memo(function Labels({ camera, size, bands, frames, selected, drag, pickedBand, renaming, naming, settling, canMove, act }) {
  const layer = useRef(null);
  // Where the board was when they were last placed, and whether it was moving then.
  const [placed, setPlaced] = useState(() => ({ view: camera.live.current, moving: false }));
  const was = useRef(placed);
  was.current = placed;
  const sizeNow = useRef(size);
  sizeNow.current = size;

  // After every placing, the layer sits where it was placed for: nowhere, unless the
  // board has moved again since.
  useLayoutEffect(() => {
    const at = camera.live.current;
    const v = placed.view;
    const el = layer.current;
    if (el) el.style.transform = at.k === v.k && (at.x !== v.x || at.y !== v.y) ? `translate3d(${at.x - v.x}px, ${at.y - v.y}px, 0)` : '';
  });

  useEffect(() => camera.watch((at, still) => {
    const v = was.current.view;
    const el = layer.current;
    if (at.x === v.x && at.y === v.y && at.k === v.k) {
      if (el) el.style.transform = '';
      if (still && was.current.moving) setPlaced({ view: at, moving: false });
      return;
    }
    const dx = at.x - v.x;
    const dy = at.y - v.y;
    const { w, h } = sizeNow.current;
    if (!still && was.current.moving && at.k === v.k && Math.abs(dx) < w / 3 && Math.abs(dy) < h / 3) {
      if (el) el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      return;
    }
    const next = { view: at, moving: !still };
    if (still) setPlaced(next);
    else flushSync(() => setPlaced(next));
  }), [camera]);

  const view = placed.view;
  // How far past each edge a name is placed: a third of the window while the board
  // moves, so the layer can slide that far before anything has to be placed again, and
  // nothing at rest.
  const sx = placed.moving ? size.w / 3 : 0;
  const sy = placed.moving ? size.h / 3 : 0;

  return (
      <div
        className={'st-labels is-' + (view.k >= 0.45 ? 'full' : view.k >= READABLE ? 'brief' : 'quiet') + (settling ? ' is-settling' : '')}
        /* Every section's name is the same size, and that size is the board's: one
           number, read by the stylesheet, rather than a style on each one. */
        style={{ '--name': nameSize(view.k) + 'px' }}
      >
        <div ref={layer} className="st-labels-move">
        {bands.filter(band => band.chrome).map((band, i, shown) => {
          // A section's name sits above the top left corner of its own box and stays
          // there. It does not follow the window down the board: a name that slides
          // along as you scroll is a name floating over the work, and then there is no
          // telling by looking which box it belongs to. Scroll the box's top off the
          // window and its name goes with it, which is what the contents in the corner
          // is for.
          const left = view.x + band.x * view.k;
          const right = left + band.width * view.k;
          const top = view.y + band.y * view.k;
          const bottom = top + band.height * view.k;
          const text = nameSize(view.k);
          const bar = nameBar(text);
          // The air above the box is world air, so far enough out there is not a name's
          // worth of it left. A name is never written on the box before it: when the gap
          // runs out it comes down onto its own box's top edge, over its own padding,
          // which is its own ground.
          //
          // Only a box really above this one counts: overlapping it across and ending
          // above its top. With sections side by side the one before in the list is the
          // neighbour to the left, whose bottom is far below this top, and every name
          // after the first was pushed down onto its own box's edge.
          const lid = shown.reduce((most, b) => {
            if (b === band || b.y + b.height > band.y) return most;
            if (b.x >= band.x + band.width || b.x + b.width <= band.x) return most;
            return Math.max(most, view.y + (b.y + b.height) * view.k + 2);
          }, -Infinity);
          const at = Math.max(top - bar - 8, Math.min(lid, top + 4));
          // Off the window, or more name than box: a word wider than the thing it names
          // is a word across the work.
          if (at < 4 - sy || at > size.h - bar - 8 + sy || right < 24 - sx || left > size.w - 24 + sx) return null;
          if (nameWidth(band.name, text + 1) + 34 > band.width * view.k) return null;
          return (
          <div
            key={band.id}
            className={'st-band-bar'
              + (drag?.target?.section === band.id ? ' is-target' : '')
              + (band.id === pickedBand ? ' is-chosen' : '')}
            onPointerDown={ev => { ev.stopPropagation(); if (ev.button === 0) { act.current.setChosenBand(band.id); act.current.setPickedBand(band.id); act.current.select(''); } }}
            onContextMenu={ev => act.current.sectionMenu(ev, band)}
            style={{ left, top: at }}
          >
            {renaming === band.id ? (
              <input
                className="st-band-name-input"
                defaultValue={band.name}
                autoFocus
                onBlur={e => { act.current.setRenaming(''); act.current.onRenameSection(band.id, e.target.value); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') act.current.setRenaming('');
                }}
              />
            ) : (
              <b onDoubleClick={() => act.current.setRenaming(band.id)} title="Double-click to rename">{band.name}</b>
            )}
            <span className="st-band-count">{band.count}</span>
            {canMove ? (
              <>
                <button
                  className="st-band-move"
                  title="Move this section up"
                  disabled={band.id === bands[0]?.id}
                  onClick={() => act.current.onMoveSection(band.id, -1)}
                >
                  &#9650;
                </button>
                <button
                  className="st-band-move"
                  title="Move this section down"
                  disabled={band.id === bands[bands.length - 1]?.id}
                  onClick={() => act.current.onMoveSection(band.id, 1)}
                >
                  &#9660;
                </button>
              </>
            ) : null}
            <button
              className="st-band-x"
              title={band.count ? 'Remove this section. Its frames move to the one above.' : 'Remove this section'}
              onClick={() => act.current.onRemoveSection(band.id)}
            >
              &times;
            </button>
          </div>
          );
        })}

        {frames.map(f => {
          // A name for a frame nobody can see is a name nobody can read. On a board of
          // eighty frames that is seventy of them, placed again every time the board
          // moves, so the ones off the edge are not drawn at all.
          const x = view.x + f.x * view.k;
          const width = f.width * view.k;
          const y = view.y + f.y * view.k;
          if (x > size.w + 80 + sx || x + width < -80 - sx || y > size.h + 40 + sy || y + f.height * view.k < -80 - sy) return null;
          // A name wider than the frame it names is not hidden and not cut off with
          // dots: it runs to the frame's own edge and fades out there, and hovering it
          // gives you the whole of it. Every name on the board comes and goes together
          // with the zoom, so there is never a row where some frames are named and
          // others are not.
          const text = nameSize(view.k);
          const cut = nameWidth(f.title, text) + 16 > width;

          const band = bands.find(b => b.id === f.section);
          const dx = drag?.id === f.id ? drag.dx * view.k : 0;
          const dy = drag?.id === f.id ? drag.dy * view.k : 0;
          // A name sits in the strip of box above its own frame, and that strip is world
          // air: at half the zoom there is half as much of it. So the name is lifted by
          // as much as there is room for, never by more. Lifted by a fixed thirty pixels
          // it came down over the top of the screen it names as soon as the board was
          // pulled back, which is a word written across the work.
          const bar = nameBar(text);
          const room = band && band.chrome ? (band.inset || 0) * view.k : Infinity;
          const lift = Math.min(bar + 5, Math.max(2, room - 2));
          const top = view.y + f.y * view.k - lift;
          return (
            <div
              key={f.id}
              className={'st-frame-bar' + (cut ? ' is-cut' : '') + (f.id === selected ? ' is-selected' : '')}
              style={{
                left: view.x + f.x * view.k + dx,
                top: top + dy,
                // Never wider than the frame it names, so two names cannot run into
                // each other. Shorter than that if the name is short.
                maxWidth: Math.max(44, f.width * view.k)
              }}
              onPointerDown={ev => {
                if (naming === f.id) return;
                act.current.select(f.id);
                act.current.startDrag(ev, f);
              }}
            >
              {naming === f.id ? (
                <input
                  className="st-name-input"
                  defaultValue={f.title}
                  autoFocus
                  onPointerDown={e => e.stopPropagation()}
                  onBlur={e => { act.current.setNaming(''); act.current.onRename(f.id, e.target.value); }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') act.current.setNaming('');
                  }}
                />
              ) : (
                <b
                  onDoubleClick={() => { if (f.canRename && onRename) act.current.setNaming(f.id); }}
                  title={f.canRename ? 'Double-click to rename' : undefined}
                >
                  {f.title}
                </b>
              )}
              {/* One press that always works. The right button is not ours to rely on:
                  inside an editor's panel the editor can take it before the page ever
                  sees it, and then nothing happens, which is worse than no menu at all. */}
              <button
                className="st-bar-more"
                title="What can be done to this frame"
                aria-label="What can be done to this frame"
                onPointerDown={ev => ev.stopPropagation()}
                onClick={ev => {
                  ev.stopPropagation();
                  act.current.select(f.id);
                  const box = ev.currentTarget.getBoundingClientRect();
                  act.current.setMenu({ frame: f, x: Math.round(box.left), y: Math.round(box.bottom + 4) });
                }}
              >
                <MoreIcon />
              </button>

              {/* The name, and what the board has to say about this frame right now.
                  Everything you can do to it is under the right button, so none of it
                  is here: a row of buttons over every frame is a row you read past,
                  and the board is for looking at the work.
                  What the last check found is not here either: a number after every
                  name is a row of numbers down the board, and it already says so on the
                  bar along the bottom when the frame is chosen. */}
              {/* A screen scrolls down, and that is what it is for. One that scrolls
                  across has something wider than the screen, which is a mistake on any
                  device, so it says so where the frame's name is. */}
              {f.sideways ? (
                <span
                  className="st-found st-wide"
                  title={`The page is ${f.sideways.by}px wider than this frame${f.sideways.clipped ? ', and hides it instead of scrolling' : ', so there is a horizontal scrollbar'}. Check this frame to see what is wider.`}
                >
                  {f.sideways.clipped ? 'Cut off at the side' : 'Scrolls sideways'}
                </span>
              ) : null}
              {f.stale ? (
                <span
                  className="st-found st-wide"
                  title={`The code this page was drawn from is newer than the page: ${f.stale.join(', ')}. The page may no longer match it.`}
                >
                  Code changed
                </span>
              ) : null}
              {f.note ? <span className="st-said">{f.note}</span> : null}
            </div>
          );
        })}
        </div>
      </div>

  );
});

// One frame on the board: where it is, its body, and what pressing it does. Its own
// component, kept while nothing about it changes, so choosing a frame draws two of them
// (the one let go and the one chosen) rather than every frame on the board.
const FrameBox = memo(function FrameBox({ f, selected, inside, dx, dy, act }) {
  const dragging = dx !== null;
  return (
    <div
      data-id={f.id}
      className={'st-frame' + (selected ? ' is-selected' : '') + (inside ? ' is-inside' : '') + (dragging ? ' is-moving' : '')}
      style={{
        left: f.x,
        top: f.y,
        width: f.width,
        transform: dragging ? `translate(${dx}px, ${dy}px)` : undefined
      }}
      // Choosing a frame does not move the board. It used to bring the frame into
      // the middle at a zoom it fits, which threw away wherever you had got to:
      // you line two frames up to compare them, click one, and the other is gone.
      // Ctrl or Cmd with the click is how you ask for it to be fitted, and the 2
      // key still fits whatever is chosen.
      onPointerDown={ev => {
        if (!selected) act.current.select(f.id);
        if (ev.ctrlKey || ev.metaKey) act.current.centreOn(f.id);
      }}
      onPointerEnter={() => {
        const warming = act.current.warming;
        clearTimeout(warming.current);
        warming.current = setTimeout(() => warmAhead(f), 350);
      }}
      onPointerLeave={() => clearTimeout(act.current.warming.current)}
      onDoubleClick={() => act.current.setInside(f.id)}
      onContextMenu={ev => {
        ev.preventDefault();
        act.current.select(f.id);
        act.current.setMenu({ frame: f, x: ev.clientX, y: ev.clientY });
      }}
    >
      {f.body}

      {selected ? (
        <>
          <span className="st-handle st-handle--e" onPointerDown={e => act.current.startResize(e, f, 'x')} />
          <span className="st-handle st-handle--s" onPointerDown={e => act.current.startResize(e, f, 'y')} />
          <span className="st-handle st-handle--se" onPointerDown={e => act.current.startResize(e, f, 'xy')} />
        </>
      ) : null}
    </div>
  );
});

// Three things, and no more: how big it is, a look over it, and what that look found.
//
// Everything else that was here was a way of nudging a number. A frame is a size
// something ships at, so the size is chosen from the sizes that exist, and typing one in
// is what "Custom" is for.

// What you can do to a frame, where the pointer is.
//
// The same things the frame's own bar and its panel offer, in the place a person looks
// for them: under the right button. Nothing lives only here, so nobody has to find it.
function MoreIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="2.5" cy="6" r="1.1" fill="currentColor" />
      <circle cx="6" cy="6" r="1.1" fill="currentColor" />
      <circle cx="9.5" cy="6" r="1.1" fill="currentColor" />
    </svg>
  );
}

function Menu({ pick, at, onClose, onReload, onCheck, onFit, onBezel, onRename, onDelete, section }) {
  const { x, y } = at;
  const frame = at.frame || { actions: [] };
  const ref = useRef(null);
  const [place, setPlace] = useState({ left: x, top: y });

  // Kept inside the window: a menu opened near an edge would otherwise open where it
  // cannot be read.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    setPlace({
      left: Math.max(8, Math.min(x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - box.height - 8))
    });
  }, [x, y]);

  useEffect(() => {
    const away = ev => { if (!ref.current || !ref.current.contains(ev.target)) onClose(); };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [onClose]);

  const frameItems = [
    ...(frame.actions || []).map(action => ({ label: action.label, title: action.title, run: action.onClick })),
    onReload ? { label: 'Reload', title: 'Load this page again', run: () => onReload(frame.id) } : null,
    onFit && !frame.band ? { label: 'Show full content', title: 'As tall as the whole page, however long it runs', run: () => onFit(frame) } : null,
    onBezel && frame.band ? {
      label: frame.bezel === false ? 'Show the device' : 'Hide the device',
      title: frame.bezel === false
        ? 'Draw the phone round this frame: its band, its corners, its island and the bar at the bottom'
        : 'Just the screen, with nothing round it',
      run: () => onBezel(frame.id, frame.bezel === false)
    } : null,
    onCheck ? { label: 'Check this frame', title: 'The words, the claims, what cannot be read', run: () => onCheck(frame.id) } : null,
    frame.canRename && onRename ? { label: 'Rename', title: 'Rename this frame and its file', run: () => onRename(frame.id) } : null,
    frame.canDelete && onDelete ? { label: 'Delete frame', title: 'Its file goes to .designbook/.trash', run: () => onDelete(frame.id), gone: true } : null
  ].filter(Boolean);

  // Over an element: what can be done with it, and under that the two things about the
  // frame that are wanted most. Over nothing: the frame's own menu.
  const items = at.section && section
    ? [
        { group: 'Export' },
        { label: 'PDF, a page per screen', title: 'One file, ready to send or print', run: () => section.exportAs('pdf') },
        { label: 'One image of the section', title: 'Every screen in a row with its name, as on the board', run: () => section.exportAs('sheet') },
        { label: 'A picture of each screen...', title: 'PNG, JPEG or WebP, in a folder', run: () => section.exportAs('images') },
        { group: 'Section' },
        { label: 'Fit on screen', title: 'Bring the whole section into view', run: section.fit },
        { label: 'Copy screen names', title: 'Every screen in it, one per line', run: section.copyNames },
        { label: 'Rename', title: 'Rename this section', run: section.rename },
        ...(section.setArrange ? [
          { group: 'Arrange sections' },
          { label: (section.arrange !== 'down' ? '\u2713 ' : '') + 'Side by side', title: 'Every section in one row, left to right', run: () => section.setArrange('across') },
          { label: (section.arrange === 'down' ? '\u2713 ' : '') + 'One under another', title: 'Every section in one column, top to bottom', run: () => section.setArrange('down') }
        ] : [])
      ]
    : at.element
    ? [
        ...pick.menuItems(at.element),
        { group: 'Frame' },
        ...frameItems.filter(i => i.label === 'Reload' || i.label === 'Show full content' || i.label.endsWith('the device'))
      ]
    : frameItems;

  return (
    <div
      ref={ref}
      className="st-context"
      style={{ left: place.left, top: place.top }}
      onContextMenu={ev => ev.preventDefault()}
      // The menu sits inside the board, whose own press handler closes it. Without this a
      // real press shut the menu before its click could land on the item.
      onPointerDown={ev => ev.stopPropagation()}
    >
      <p className="st-context-what">{at.section ? at.section.name : at.element ? labelOf(at.element.el) : frame.title}</p>
      {items.map((item, n) => item.group ? (
        <p key={'g' + n} className="st-context-group">{item.group}</p>
      ) : (
        <button
          key={item.label}
          className={'st-context-item' + (item.gone ? ' is-gone' : '')}
          title={item.title}
          onClick={() => { onClose(); item.run(); }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

// Everything about the board, under one button in the corner it is not working in.

// What a frame can be shown on. `own` is the device its page was written for.
const DEVICES = [
  { id: 'own', label: 'As written' },
  { id: 'iphone', label: 'iPhone' },
  { id: 'android', label: 'Android' },
  { id: 'ipad', label: 'iPad' },
  { id: 'web', label: 'MacBook' },
  { id: 'none', label: 'No device' }
];

function BoardMenu({ grid, onGrid, framed, onBezel, onPosters, onDevice, chosen, bands, frames }) {
  const [showing, setShowing] = useState('');   // 'history', 'device', or nothing
  const some = framed.length;
  const on = some > 0 && framed.some(f => f.bezel !== false);

  const bezels = () => {
    framed.forEach(f => onBezel(f.id, !on));
    if (onPosters) onPosters(framed.map(f => f.id));
  };

  // Changing the device is about a frame, so it is offered when there is a frame: pick
  // one, then say what to show it on. With nothing picked this menu is about the whole
  // board, and the whole board has no one device to be on, so only the switches are here.
  const canSwap = !!(onDevice && chosen);
  useEffect(() => { if (!canSwap && showing === 'device') setShowing(''); }, [canSwap, showing]);

  // The frames it is applied to: the chosen frame's own section, which is the unit
  // somebody thinks in. One frame on a different device from the rest of its row is a
  // row that no longer compares.
  const section = chosen ? bands.find(b => b.id === chosen.section) : null;
  const inSection = section ? frames.filter(f => f.section === section.id) : (chosen ? [chosen] : []);
  const nowOn = (() => {
    const kinds = new Set(inSection.map(f => f.device || 'own'));
    return kinds.size === 1 ? [...kinds][0] : '';
  })();

  const swap = id => {
    onDevice(inSection.map(f => f.id), id === 'own' ? '' : id);
    if (onPosters) onPosters(inSection.map(f => f.id));
    setShowing('');
  };

  return (
    <div className="st-boardmenu">
      <Pop wide label={<HamburgerIcon />} title="The board: the grid, the devices, what it has saved">
        {showing ? (
          <div className="st-pop-page">
            <nav className="st-crumbs">
              <button onClick={() => setShowing('')}>
                <span aria-hidden="true">&lsaquo;</span>
                This board
              </button>
              <i>/</i>
              <b>{showing === 'history' ? 'History' : 'Device'}</b>
            </nav>
            {showing === 'history' ? <History inline /> : (
              <div className="st-pop-acts" style={{ paddingTop: 8 }}>
                <p className="st-pop-line">
                  Applies to every frame in {section ? <b>{section.name}</b> : <b>{chosen.title}</b>}.
                </p>
                {DEVICES.map(d => (
                  <button key={d.id} onClick={() => swap(d.id)} aria-pressed={nowOn === d.id}>
                    {d.label}
                    {nowOn === d.id ? <i className="st-tick is-on" /> : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <h4>This board</h4>
            <div className="st-pop-acts">
              <button onClick={onGrid} aria-pressed={grid}>
                Grid
                <Switch on={grid} />
              </button>
              {some && onBezel ? (
                <button onClick={bezels} aria-pressed={on} title={on ? 'Just the screens' : 'Draw the phone round every frame that has one'}>
                  Bezel
                  <Switch on={on} />
                </button>
              ) : null}
              {canSwap ? (
                <button onClick={() => setShowing('device')} title={`What to show ${chosen.title} on`}>
                  Device
                  <i className="st-pop-go">&rsaquo;</i>
                </button>
              ) : null}
              <button onClick={() => setShowing('history')}>
                History
                <i className="st-pop-go">&rsaquo;</i>
              </button>
            </div>
          </>
        )}
      </Pop>
    </div>
  );
}

// A switch, because a tick on its own does not say that the other state exists: with one
// row ticked and one not, the unticked one reads as missing rather than as off.
const Switch = ({ on }) => <i className={"st-toggle" + (on ? " is-on" : "")} aria-hidden="true" />;

const FitIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path d="M6 2.5H3.5a1 1 0 0 0-1 1V6M10 2.5h2.5a1 1 0 0 1 1 1V6M6 13.5H3.5a1 1 0 0 1-1-1V10M10 13.5h2.5a1 1 0 0 0 1-1V10"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const CopyIcon = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <rect x="5.4" y="5.4" width="8.2" height="8.2" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M10.6 5.4V4.4a2 2 0 0 0-2-2H4.4a2 2 0 0 0-2 2v4.2a2 2 0 0 0 2 2h1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

const HamburgerIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

// A small thing that opens over the bar, and shuts when you press away from it.
function Pop({ label, chip, wide, title, children }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = ev => { if (box.current && !box.current.contains(ev.target)) setOpen(false); };
    const esc = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); setOpen(false); } };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  return (
    <span className="st-pop" ref={box}>
      <button className={'st-btn' + (open ? ' st-btn--on' : '')} title={title} onClick={() => setOpen(v => !v)}>
        {label}
        {chip ? <i className="st-pop-chip">{chip}</i> : null}
      </button>
      {open ? <div className={'st-pop-body' + (wide ? ' is-wide' : '')}>{children}</div> : null}
    </span>
  );
}

// How big the frame is, and how to change it.
function SizeMenu({ frame, onResize, onFit }) {
  const sizes = FRAME_GROUPS.flatMap(([group, grow, list]) =>
    list.map(([label, w, h]) => ({ group, label, w, h })));
  const [custom, setCustom] = useState(!sizes.some(x => x.w === frame.width && x.h === frame.height) && !frame.band);
  const [w, setW] = useState(frame.width);
  const [h, setH] = useState(frame.height);

  useEffect(() => {
    setW(frame.width);
    setH(frame.height);
    setCustom(!sizes.some(x => x.w === frame.width && x.h === frame.height));
  }, [frame.id, frame.width, frame.height]);

  const choose = value => {
    if (value === 'custom') return setCustom(true);
    if (value === 'fit') { setCustom(false); return onFit && onFit(); }
    const [pw, ph] = value.split('x').map(Number);
    setCustom(false);
    onResize(pw, ph);
  };

  const commit = () => {
    const width = Math.max(40, Number(w) || frame.width);
    const height = Math.max(40, Number(h) || frame.height);
    setW(width);
    setH(height);
    onResize(width, height);
  };

  return (
    <>
      <select
        className="st-select"
        value={frame.fit || frame.measuring ? 'fit' : custom ? 'custom' : `${frame.width}x${frame.height}`}
        onChange={e => choose(e.target.value)}
      >
        {onFit ? (
          <option value="fit">
            Show full content
            {frame.measuring ? ' \u00b7 measuring' : frame.fit ? ` \u00b7 ${frame.width} x ${frame.height}` : ''}
          </option>
        ) : null}
        {FRAME_GROUPS.map(([group, grow, list]) => (
          <optgroup key={group} label={group}>
            {list.map(([label, pw, ph]) => (
              <option key={label} value={`${pw}x${ph}`}>{label} &middot; {pw} x {ph}</option>
            ))}
          </optgroup>
        ))}
        <option value="custom">Custom{custom ? ` \u00b7 ${frame.width} x ${frame.height}` : ''}</option>
      </select>
      {custom ? (
        <div className="st-row">
          <label>W<input type="number" value={w} onChange={e => setW(e.target.value)} onBlur={commit} /></label>
          <label>H<input type="number" value={h} onChange={e => setH(e.target.value)} onBlur={commit} /></label>
        </div>
      ) : null}
    </>
  );
}

// Everything about the frame that is chosen, on one bar along the bottom.
//
// There was a panel on the right as well, and the two said different halves of the same
// thing: the panel what the frame is, the bar what you can do to it. Two places to look
// for one frame is one too many, and the panel sat over the work in the corner where the
// work is. So it is all here, and what does not fit on a row opens over it.
function SelectionBar({ frame, pick, storageKey, onResize, onReload, onCheck, onCopy, onFit, onBezel, onDelete }) {
  const acts = [
    // `Copy name` is the icon beside the title now, and it copies more than the name.
    ...(frame.actions || []).filter(a => a.label !== 'Copy name')
      .map(a => ({ label: a.label, title: a.title, run: a.onClick })),
    onReload ? { label: 'Reload', title: 'Load this page again', run: onReload } : null,
    onBezel ? {
      label: frame.bezel === false ? 'Show device' : 'Hide device',
      title: frame.bezel === false
        ? 'Draw the phone round this frame: its band, its corners, its island and the bar at the bottom'
        : 'Just the screen, with nothing round it',
      run: onBezel
    } : null,
    onCheck ? { label: 'Check', title: 'The words, the claims, what cannot be read', run: onCheck } : null,
    pick && pick.live && pick.actions ? {
      // A picture of what is chosen, to draw on and then copy.
      //
      // Snip was "cut a region out as a picture", which is half of this and the dull
      // half: what people did with the picture was mark the thing that was wrong on it
      // and send it to somebody. So the picture is taken and opened to be drawn on, and
      // what you copy is the drawing.
      label: 'Annotate',
      title: 'A picture of what is chosen, to draw on and copy',
      run: () => pick.actions.annotate()
    } : null,
    pick && pick.live ? {
      label: 'Snip a region',
      title: 'Drag a box on this frame, to annotate or copy just that (S)',
      run: () => pick.setSnip(on => !on),
      on: pick.snip
    } : null
  ].filter(Boolean);

  // The element chosen inside the frame, if it is one rather than several.
  const picks = (pick && pick.picks) || [];
  const lead = picks.length === 1 ? picks[0] : null;
  const detail = lead && pick.details ? pick.details[lead.i] : null;
  const source = detail && detail.source;
  const elName = picks.length > 1
    ? `${picks.length} chosen`
    : lead
      ? (lead.kind === 'region' ? 'Region' : labelOf(lead.el))
      : '';
  // The most exact thing there is, in the order of how much it says.
  // The short path, because the long one is this machine's home folder and nobody needs
  // to read that to find the file.
  const where = frame.file || frame.path || frame.title;

  // What goes on the clipboard.
  //
  // With an element chosen it is the board's own prompt, the same text the element menu's
  // "Copy prompt" writes: the frame and its file, the element, the selector it was matched
  // by, its real classes, the file and line it came from and which component owns it, its
  // size and position, the type, colour, background, border and radius with the token
  // names where there are tokens, the padding, margin, gap and display, and anything the
  // check found wrong with that element. That is what an agent needs to go and change it,
  // and writing a second, thinner version of it here would only be a worse one that drifts.
  //
  // With nothing chosen there is nothing to describe, so it is the file.
  // The same thing in a few words, for the bar and the button's tooltip: the whole of it
  // is several lines, and a tooltip is not where you read those.
  const copyWhat = !lead
    ? where
    : source && source.file
      ? `${elName} \u00b7 ${source.file}${source.line ? ':' + source.line : ''}`
      : detail && detail.selector
        ? `${elName} \u00b7 ${detail.selector}`
        : elName;

  // The same set the list shows, so the button cannot say eight while the list has five.
  const ignored = useIgnored(storageKey);
  const live = ((frame.check && frame.check.issues) || []).filter(i => !ignored.kinds.has(i.kind));
  const issues = live.length;
  const worst = live.filter(i => i.severity === 'bad').length;

  return (
    <div className="st-selbar" onPointerDown={e => e.stopPropagation()}>
      {/* What is chosen, and one button to copy it.
          The frame on its own is the frame; with an element chosen it is that element
          inside it, and the thing you want on the clipboard is the second one: a file and
          a line and what it is, which is enough for somebody (or Claude) to go and change
          it. One icon rather than a word, because the name beside it already says what
          would be copied. */}
      <span className="st-selbar-what">
        <b title={frame.file || frame.title}>{frame.title}</b>
        {elName ? <><i className="st-selbar-sep">/</i><span title={copyWhat}>{elName}</span></> : null}
      </span>
      <button
        className="st-selbar-copy"
        title={lead
          ? `Copy ${copyWhat} \u2014 its selector, classes, the line it came from and how it looks`
          : `Copy ${where}`}
        onClick={() => {
          if (lead && pick.actions) pick.actions.copyPrompt();
          else if (onCopy) onCopy(frame.id, where + '\n');
        }}
      >
        <CopyIcon />
      </button>

      <span className="st-selbar-rule" />

      {frame.check ? (
        <Pop label={`${issues} ${issues === 1 ? 'issue' : 'issues'}`} chip={worst ? `${worst} bad` : null} wide>
          <Found frame={frame} onCopy={onCopy} ignored={ignored} />
        </Pop>
      ) : null}

      {/* Every action under one button, and that button is always the last thing on the
          bar.
          Laid out in a row they were seven buttons wide and the bar ran past the window,
          so the last of them was cut in half by the edge: a button you can see and
          cannot press is worse than one you cannot see. A list opens upward and is as
          long as it needs to be. It stays at the end whatever else the bar is showing,
          so it is in the same place every time you reach for it. */}
      {acts.length || onDelete ? (
        <Pop label={<HamburgerIcon />} title="The size, the file, and what can be done to this frame">
          <h4>Size</h4>
          <SizeMenu frame={frame} onResize={onResize} onFit={onFit} />
          {/* The file is not listed here. It is what the copy button beside the name
              puts on the clipboard, which is the only thing anybody does with it. */}
          <h4>This frame</h4>
          <div className="st-pop-acts">
            {acts.map(a => (
              <button key={a.label} className={a.on ? 'is-on' : ''} title={a.title} onClick={a.run}>
                {a.label}
                {a.on ? <i className="st-tick is-on" /> : null}
              </button>
            ))}
            {/* Last, and marked: the one thing in here you cannot take back by pressing
                it again. */}
            {onDelete ? (
              <button
                className="is-gone"
                title="Throw this frame away. Its file goes to .designbook/.trash"
                onClick={onDelete}
              >
                Delete frame
              </button>
            ) : null}
          </div>
        </Pop>
      ) : null}
    </div>
  );
}

// Kinds of finding this person has said they do not want to see.
//
// Per board and per person, in the browser. It is a decision about what you are willing
// to look at, not about the work: writing it into the `.designbook` file would put it in
// everybody's diff and quietly change what the check reports for the whole team. Nothing
// is deleted either way, so the line at the foot brings them all back.
function useIgnored(storageKey) {
  const key = 'st-ignore:' + storageKey;
  const [kinds, setKinds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch (_) { return new Set(); }
  });
  const save = next => {
    setKinds(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch (_) {}
  };
  return {
    kinds,
    hide: kind => save(new Set([...kinds, kind])),
    showAll: () => save(new Set())
  };
}

function Found({ frame, onCopy, ignored }) {
  const check = frame.check;
  if (check.failed) return <p className="st-note-line st-bad">Could not check it: {check.failed}</p>;
  const issues = check.issues || [];
  if (!issues.length) return <p className="st-note-line">Nothing found.</p>;

  // `||` on a rank of zero is the bug that kept the worst findings at the bottom: `bad`
  // ranks 0, and `0 || 2` is 2, so every bad one sorted as though its severity were
  // unknown and the list opened on whatever happened to be first.
  const order = { bad: 0, warn: 1 };
  const rank = i => (i.severity in order ? order[i.severity] : 2);
  const sorted = [...issues].sort((a, b) => rank(a) - rank(b));
  const shown = sorted.filter(i => !ignored.kinds.has(i.kind));
  const quiet = sorted.length - shown.length;

  // What you can see, not what was found: a kind you have dismissed is one you have said
  // you are not acting on, and pasting it to an agent anyway asks for work you turned down.
  const asText = () => [
    `${frame.title} (${frame.width} x ${frame.height})`,
    frame.path ? frame.path : '',
    '',
    ...shown.map(i => {
      const many = i.count > 1 ? ` (${i.count} places${i.also && i.also.length ? `: ${i.also.join(', ')}` : ''})` : '';
      return `- ${i.kind}: ${i.what ? `"${i.what}" ` : ''}${i.detail}${many}${i.where ? ` [${i.where}]` : ''}`;
    }),
    '',
    'Fix these in that file, then check the frame again.'
  ].filter(l => l !== undefined).join('\n');

  const worst = shown.filter(i => i.severity === 'bad').length;

  // It used to be a shut `<details>` inside the panel, because it was the longest thing
  // there and the least often wanted. It opens from the bar now, so the opening is
  // already done and a second one inside it is a door behind a door: this is the list.
  return (
    <div className="st-findings">
      <div className="st-findings-head">
        <span>
          {shown.length} to look at
          {worst ? <i className="st-findings-bad">{worst} bad</i> : null}
        </span>
        <button
          className="st-findings-copy"
          title="The whole list, to paste into Claude, which can fix them where they live"
          onClick={() => onCopy && onCopy(frame.id, asText())}
        >
          Copy
        </button>
      </div>
      <ul className="st-findings-list">
        {shown.map((i, n) => (
          <li key={n} className={i.severity === 'bad' ? 'is-bad' : ''}>
            <span className="st-findings-dot" aria-hidden="true" />
            <div className="st-findings-what">
              <b>
                {i.kind}
                {i.count > 1 ? <i className="st-findings-count">{i.count}</i> : null}
              </b>
              {i.what ? <q>{i.what}{i.also && i.also.length ? `, ${i.also.join(', ')}` : ''}</q> : null}
              <em>{i.detail}</em>
            </div>
            {/* Silences this kind, not this one finding: the same thing wrong in ten
                places is ten rows, and dismissing them one at a time is not dismissing
                anything. */}
            <button
              className="st-findings-hide"
              title={`Stop showing "${i.kind}" on this board`}
              onClick={() => ignored.hide(i.kind)}
            >
              &times;
            </button>
          </li>
        ))}
      </ul>
      {quiet ? (
        <button className="st-findings-back" onClick={ignored.showAll}>
          {quiet} hidden &middot; show {quiet === 1 ? 'it' : 'them'} again
        </button>
      ) : null}
    </div>
  );
}
