// A picture of every frame, for when the frame is too small to run.
//
// Zoomed out to see the whole board, a frame is a few hundred pixels across, and running
// eighty applications to draw eighty thumbnails is exactly what the board must not do.
// So a frame that is too small to be worth running shows a picture of itself instead:
// drawn once by the headless browser, kept on disk, and shown at once. The picture is
// also what a frame shows while its page is still loading, so waking one never flashes
// white.
//
// Where they live: outside the repo. They are a cache that can be thrown away, and a
// folder of JPEGs in somebody's project is a folder somebody commits.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withPage, draw, pictures, brokenPage, holdStill } from './chrome.js';

export function cacheRoot(boardRoot) {
  const base = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Caches')
    : process.platform === 'win32'
      ? (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
      : (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  const which = crypto.createHash('sha1').update(String(boardRoot)).digest('hex').slice(0, 10);
  return path.join(base, 'design-book', which);
}

const stem = id => String(id).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'frame';

export function posterFiles(boardRoot, id, kind) {
  const dir = path.join(cacheRoot(boardRoot), 'posters');
  return {
    dir,
    img: path.join(dir, stem(id) + '.' + (kind === 'png' ? 'png' : 'jpg')),
    meta: path.join(dir, stem(id) + '.json')
  };
}

// What is on disk is held for a moment. The board asks for every frame's picture each time
// it reads the board, which is a file read and a stat for each of fifty frames on every
// poll, and nearly always the same answer. Whatever this module writes or throws away is
// forgotten at once, so a picture drawn here is reported the moment it exists; one written
// by another window on the same board is seen a couple of seconds later.
const onDisk = new Map();   // meta file -> { at, meta, img } or { at, none: true }
const HOLD = 2000;
function diskPoster(boardRoot, id) {
  const files = posterFiles(boardRoot, id, 'jpg');
  const had = onDisk.get(files.meta);
  if (had && Date.now() - had.at < HOLD) return had;
  let seen = { at: Date.now(), none: true };
  try {
    const meta = JSON.parse(fs.readFileSync(files.meta, 'utf8'));
    // A picture of a frame with a phone round it is a PNG, because the board has to show
    // through where the chassis is not. Everything else is a JPEG, which is a quarter of
    // the weight for the same thumbnail.
    const img = posterFiles(boardRoot, id, meta.kind).img;
    if (fs.existsSync(img)) seen = { at: Date.now(), meta, img };
  } catch (_) {}
  onDisk.set(files.meta, seen);
  return seen;
}
const forgetDisk = (boardRoot, id) => onDisk.delete(posterFiles(boardRoot, id, 'jpg').meta);

// What a picture is of.
//
// A poster is current when everything it is a picture of is what it was drawn from: the
// frame's own file, its size, its device, and the look every page shares (`want.look`:
// the project's tokens and fonts, the parts, the assets, the kit, the renderer).
//
// A STALE PICTURE IS NOT BETTER THAN NOTHING. It used to be kept "until somebody looked at
// the real thing", and a board zoomed out then showed every onboarding screen in the kit's
// blue while zoomed in they were the project's pink: the tokens had changed, no page file
// had, so every picture still counted as current (KNOWN-ISSUES 7, again). A frame with no
// picture says so and asks for one; a frame with the wrong one lies.
//
// A DIFFERENT SIZE IS NOT STALE, IT IS THE WRONG PICTURE. Stretching a 393 wide picture
// across a 474 wide frame is not a slightly old board, it is a board of squashed screens,
// and that is what the day the device arrived looked like from far enough out to see
// posters rather than pages. One of those is thrown away and the frame waits for its own.

export function readPoster(boardRoot, id, want) {
  try {
    const seen = diskPoster(boardRoot, id);
    if (seen.none) return null;
    const meta = seen.meta;
    const files = { img: seen.img };
    if (want && 'width' in want && (meta.width !== want.width || meta.height !== want.height)) return null;
    // The device, drawn or not, is part of what the picture is of.
    //
    // Turning the phone off a frame changes what it looks like and nothing else: the
    // frame's size does not change and neither does the file's time, so the picture from
    // before was still counted as current and a board zoomed out kept showing the bezels
    // after they had been turned off, and showing none after they were turned back on.
    if (want && 'bezel' in want && !!meta.bezel !== !!want.bezel) return null;
    // Drawn before the board knew a device needs a picture it can see through. A phone
    // on a white sheet is not a picture of this frame, and which kind this one was is
    // not written down, so it is drawn again. Once: every picture taken since says what
    // it is, and a board does this one time after an update.
    if (!meta.kind) return null;
    const fresh = !want || ((!want.changed || meta.changed === want.changed)
      && (!('look' in want) || meta.look === want.look));
    return { file: files.img, kind: meta.kind === 'png' ? 'png' : 'jpg', meta, fresh };
  } catch (_) {
    return null;
  }
}

// How big the picture is: sharp enough for a thumbnail, small enough that eighty of them
// are a few megabytes. A page forty thousand pixels tall is a picture of its top, to the
// most a JPEG can be.
const ACROSS = 640;
const MOST_DOWN = 6000;
const MOST_FRAME = 16000;

async function capture({ url, width, height }) {
  const w = Math.max(200, Math.round(width));
  const h = Math.min(MOST_FRAME, Math.max(200, Math.round(height)));
  // Ninety seconds at most: loading, every picture, holding still and the shot itself are
  // each capped inside, and this is the cap on all of them together, so a page that hangs
  // ends as a frame with no picture rather than one that says it is drawing for ever.
  return withPage({ viewport: { width: w, height: h, deviceScaleFactor: 1 }, calm: true, limit: 90000 }, async page => {
    const res = await draw(page, url, { still: true });
    // A page that answered with an error is not a picture of the frame, and showing it
    // would read as though the design itself were broken. Nor is the board's own card
    // saying the page did not compile, whatever it was answered with.
    if (!res) throw new Error('the page answered nothing');
    const broken = await brokenPage(page, res);
    if (broken) throw new Error(broken);
    // How tall the page really is.
    //
    // A frame nobody has measured is the board's default height, and the picture was taken
    // at that height: a 3,185 page in a 900 frame came out as a picture of its first 900
    // and a frame of empty below it, which is what a half drawn screen on the board was.
    // The picture is of the page, so it is taken at the page's own height, and the height
    // is reported so the frame can stop being wrong.
    const tall = await page.evaluate(() => Math.max(
      document.documentElement.scrollHeight,
      document.body ? document.body.scrollHeight : 0
    )).catch(() => 0);
    const full = Math.min(MOST_FRAME, Math.max(h, tall || 0));
    // The viewport is made as tall as what is being captured, rather than asking the
    // screenshot to reach past it. `captureBeyondViewport` did that, and this code passed
    // it, but Puppeteer dropped the option at v22 and ignores it at the 25 installed here:
    // every clip past the viewport came back as the viewport and the rest of the frame was
    // blank. That is the half drawn screen on the board, and it would have come back
    // silently on any later upgrade too.
    if (full !== h) {
      await page.setViewport({ width: w, height: full, deviceScaleFactor: 1 });
      // A taller viewport brings more of the page into view, and anything that waited to
      // be drawn until it was in view is only now being drawn.
      await pictures(page);
      await new Promise(r => setTimeout(r, 200));
    }
    await holdStill(page);
    const scale = Math.min(1, ACROSS / w, MOST_DOWN / full);
    // A page that draws a phone round itself leaves the chassis transparent, so the board
    // shows through it. A JPEG cannot hold that, and what came back instead was a white
    // sheet around every device the moment the board was pulled back far enough to show
    // pictures rather than pages. Those are taken as PNG, with the page's own background
    // left out, and nothing else changes.
    const framed = await page
      .evaluate(() => !!(document.body && document.body.hasAttribute('data-bezel')))
      .catch(() => false);
    const bytes = await page.screenshot({
      type: framed ? 'png' : 'jpeg',
      ...(framed ? { omitBackground: true } : { quality: 58 }),
      clip: { x: 0, y: 0, width: w, height: full, scale }
    });
    return { bytes: Buffer.from(bytes), kind: framed ? 'png' : 'jpg', scale, height: full };
  });
}

// One at a time, newest ask first: a board that has just been zoomed out wants the
// frames in front of you drawn before the ones off the edge, and the last thing asked for
// is the thing in front of you.
const stack = [];
const inflight = new Map();
// Two at a time: each is a page drawing, and the browser itself limits how many pages draw
// at once across everything that asks, so this only keeps it from being idle between them.
const LANES = 2;
let running = 0;

async function pump() {
  while (running < LANES && stack.length) {
    running++;
    lane().finally(() => { running--; pump(); });
  }
}

async function lane() {
  const job = stack.pop();
  try {
    const have = readPoster(job.root, job.id, job.want);
    if (have && have.fresh) { job.done({ ok: true, ...have.meta }); return; }
    if (job.ready && !(await job.ready())) { job.done({ ok: false, why: 'the page is not being served yet' }); return; }
    const { bytes, kind, scale, height } = await capture(job.shot);
    const files = posterFiles(job.root, job.id, kind);
    fs.mkdirSync(files.dir, { recursive: true });
    fs.writeFileSync(files.img, bytes);
    // The other kind, if this frame used to be one: two pictures of one frame and the
    // older one is the one nobody asked for.
    try { fs.unlinkSync(posterFiles(job.root, job.id, kind === 'png' ? 'jpg' : 'png').img); } catch (_) {}
    // The height the picture was really taken at, which is the page's, not the frame's.
    // `readPoster` matches on it, so a frame that then grows to fit asks for its own
    // picture rather than stretching this one.
    const meta = {
      width: job.want.width, height: height || job.want.height, changed: job.want.changed || 0,
      bezel: !!job.want.bezel,
      look: job.want.look || '', path: job.want.path || '',
      kind, scale, at: Date.now()
    };
    fs.writeFileSync(files.meta, JSON.stringify(meta));
    forgetDisk(job.root, job.id);
    job.done({ ok: true, ...meta });
  } catch (err) {
    job.done({ ok: false, why: err.message });
  }
}

// `ready` says whether the page is being served at all; `shot` is what to draw.
export function ensurePoster({ root, id, shot, want, ready }) {
  const key = `${root}|${id}`;
  const had = inflight.get(key);
  if (had) {
    // Asked again: it has become the newest thing asked for.
    const at = stack.indexOf(had.job);
    if (at >= 0) { stack.splice(at, 1); stack.push(had.job); }
    return had.promise;
  }
  let done;
  const promise = new Promise(resolve => { done = resolve; }).finally(() => inflight.delete(key));
  const job = { root, id, shot, want, ready, done };
  inflight.set(key, { job, promise });
  stack.push(job);
  pump();
  return promise;
}

// A frame whose page changed has a poster that is no longer a picture of it.
export function forgetPoster(boardRoot, id) {
  forgetDisk(boardRoot, id);
  const jpg = posterFiles(boardRoot, id, 'jpg');
  for (const f of [jpg.img, jpg.meta, posterFiles(boardRoot, id, 'png').img]) {
    try { fs.unlinkSync(f); } catch (_) {}
  }
}
