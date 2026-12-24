// The headless browser, shared.
//
// Measuring a frame, drawing its picture, reading what is on it and exporting it all need
// a real browser drawing the real page, and starting one is the slow part. So there is
// one, kept alive between jobs and closed when nobody has asked for a while, and every job
// borrows a page from it.
//
// Two limits, because a board of eighty frames can ask for eighty things at once:
// only a few pages are drawing at any moment (the rest wait their turn), and a page that
// is kept open on purpose, which is what a session reading one frame is, keeps the
// browser alive without taking one of those turns.

import fs from 'node:fs';

const BROWSERS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
];

// Looked for here rather than in export.js, because this is the one place a browser is
// started now. export.js hands the same function on to whoever still asks it.
export function findBrowser() {
  return BROWSERS.find(b => {
    try { fs.accessSync(b, fs.constants.X_OK); return true; } catch (_) { return false; }
  }) || '';
}

const IDLE = 60000;
// Pages drawing at once. Each is a whole page with its own scripts, and a laptop that is
// also running the project's dev server and an editor has room for a few.
const MOST = 3;

let app = null;
let launching = null;
let closing = null;
let busy = 0;
let held = 0;
const waiting = [];

async function browser() {
  if (app) return app;
  if (launching) return launching;
  launching = (async () => {
    const found = findBrowser();
    if (!found) throw new Error('No Chrome, Chromium, Brave or Edge on this machine to draw the page with.');
    const { default: puppeteer } = await import('puppeteer-core');
    const opened = await puppeteer.launch({
      executablePath: found,
      headless: true,
      args: ['--hide-scrollbars', '--disable-gpu', '--no-first-run', '--no-default-browser-check']
    });
    opened.on('disconnected', () => { if (app === opened) app = null; });
    app = opened;
    return opened;
  })().finally(() => { launching = null; });
  return launching;
}

function rest() {
  clearTimeout(closing);
  if (busy > 0 || held > 0) return;
  closing = setTimeout(async () => {
    if (busy > 0 || held > 0) return;
    const open = app;
    app = null;
    if (open) await open.close().catch(() => {});
  }, IDLE);
}

const take = () => new Promise(resolve => {
  clearTimeout(closing);
  if (busy < MOST) { busy++; resolve(); } else waiting.push(resolve);
});

// A turn handed to whoever has waited longest keeps the count where it is.
const give = () => {
  const next = waiting.shift();
  if (next) next();
  else { busy--; rest(); }
};

// The longest a job may hold a page, unless it says otherwise.
//
// A page that never finishes (a script stuck in a loop, a request that is never answered,
// a renderer that has hung) used to keep its turn for ever, and with three turns there are
// only three such pages between a working board and one where every picture says it is
// being drawn and every check says it is being analysed until the editor is restarted.
// So every job is given an end: when it comes, the page is closed under the job, which
// makes whatever it was waiting on fail at once, and the turn goes to the next one.
const LIMIT = 120000;

// Closing a page whose renderer has hung can itself hang, so it is not waited on for long.
const shut = page => Promise.race([
  page.close().catch(() => {}),
  new Promise(r => setTimeout(r, 5000))
]);

// A page for one job, closed when it is done.
//
// `fresh` turns the browser's cache off for this page. The browser is shared and kept
// alive, so a stylesheet or a picture fetched for one job is otherwise served from memory
// to the next, and an export or a check has to be of the page as it is now, not as it was
// the last time anything drew it.
//
// `limit` is how long the job may take, in milliseconds (see LIMIT).
export async function withPage(options, job) {
  await take();
  try {
    const at = await browser();
    const page = await at.newPage();
    const ms = Number(options && options.limit) || LIMIT;
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`timed out after ${Math.round(ms / 1000)} s`);
        err.timedOut = true;
        reject(err);
        shut(page);
      }, ms);
    });
    try {
      return await Promise.race([
        (async () => {
          await quiet(page);
          if (options && options.viewport) await page.setViewport(options.viewport);
          if (options && options.fresh) await page.setCacheEnabled(false).catch(() => {});
          if (options && options.calm) await calm(page);
          return job(page);
        })(),
        late
      ]);
    } finally {
      clearTimeout(timer);
      late.catch(() => {});
      await shut(page);
    }
  } finally {
    give();
  }
}

// Whether what the browser drew is the page, or the board's card saying there is no page.
//
// The board never shows a compiler's own error page: a page that does not compile is
// served as a small card of the board's own, with the reason on it (astro.js). That card is
// a perfectly good page to a browser, so a check of it found nothing wrong and an export
// of it wrote a tidy picture of the error. This says which it is, from the answer's status
// and from the card's own title, and gives the reason in the card's words, or '' when the
// page is the page.
const CARDS = ['This page did not compile', 'The page compiler did not answer', 'The page compiler is not running', 'No page at this address'];
export async function brokenPage(page, res) {
  const status = res && typeof res.status === 'function' ? res.status() : 0;
  const seen = await page.evaluate(() => {
    const b = document.body && document.body.querySelector('b');
    const p = document.body && document.body.querySelector('p');
    return { title: document.title || '', detail: p ? p.textContent.trim() : '', bold: b ? b.textContent.trim() : '' };
  }).catch(() => ({ title: '', detail: '', bold: '' }));
  const card = CARDS.find(c => seen.title === c || seen.bold === c);
  if (card) return seen.detail ? `${card}: ${seen.detail.slice(0, 300)}` : card;
  if (status >= 400) return `the page answered ${status}${seen.title ? ` (${seen.title.slice(0, 120)})` : ''}`;
  return '';
}

// A page that stays open until it is closed: for reading one frame again and again
// without drawing it again each time. It does not take one of the turns above, but it
// does keep the browser from closing under it.
export async function openPage(options) {
  clearTimeout(closing);
  const at = await browser();
  const page = await at.newPage();
  held++;
  let closed = false;
  try {
    await quiet(page);
    if (options && options.viewport) await page.setViewport(options.viewport);
    if (options && options.calm) await calm(page);
  } catch (err) {
    held--;
    await page.close().catch(() => {});
    throw err;
  }
  return {
    page,
    async close() {
      if (closed) return;
      closed = true;
      held--;
      await page.close().catch(() => {});
      rest();
    }
  };
}

// No other page's error drawn over this one.
//
// The compiler behind the board's pages is a Vite dev server, and when any page fails to
// compile it sends the error over its socket to every page that is connected, which shows
// it as an overlay on top of itself. With one browser kept open for every job, a check or an
// export of a page that is fine came back as a picture of another page's stack trace: seen
// on a copy of the Balance board, the export straight after a broken page's was the overlay,
// with the good page's title and a 200, so nothing could tell. A page that is itself broken
// is told by its answer (`brokenPage`); the overlay is taken away the moment it appears.
async function quiet(page) {
  await page.evaluateOnNewDocument(() => {
    const drop = () => { for (const el of document.querySelectorAll('vite-error-overlay')) el.remove(); };
    new MutationObserver(drop).observe(document, { childList: true, subtree: true });
  }).catch(() => {});
}

// A page that has stopped moving: animations are asked to stay still, because a frame
// drawn halfway through its entrance is a frame that is somewhere else than it will be.
//
// And a pointer is pretended: a headless browser has none, so every rule written for
// `(hover: hover)` is off, and a button's hover state is a state it cannot be in.
async function calm(page) {
  // Through the protocol rather than Puppeteer's helper: the helper refuses `hover` and
  // `pointer` as unsupported and drops the whole list with them, so none of this was ever
  // on. Reduced motion stays off: it changes what a page that honours it looks like, and
  // holdStill() below already makes motion come out the same on every draw.
  try {
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setEmulatedMedia', { features: [
      { name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' },
      { name: 'any-hover', value: 'hover' }, { name: 'any-pointer', value: 'fine' }
    ] });
  } catch (_) {}
}

// Every animation stopped at the moment worth seeing, so a picture of a page with motion is
// the same picture every time (KNOWN-ISSUES 6). One that runs once is shown where it ends,
// which is where the design rests. One that loops is shown halfway through a cycle, because
// a repeating glow or pulse is usually invisible at its start, and a picture taken there
// was a picture of nothing.
export async function holdStill(page) {
  await page.evaluate(() => {
    if (!document.getAnimations) return;
    for (const a of document.getAnimations()) {
      try {
        const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
        if (!t) continue;
        if (Number.isFinite(t.endTime)) { a.currentTime = t.endTime; a.pause(); continue; }
        const each = Number(t.duration) || 0;
        a.pause();
        a.currentTime = (Number(t.delay) || 0) + each / 2;
      } catch (_) {}
    }
  }).catch(() => {});
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
}

// Drawn, in the sense a person means: loaded, its type laid out, and a moment for what
// draws itself after that. networkidle2 rather than load, and a page that never goes
// quiet is still read, because what is on the screen by then is the answer.
export async function draw(page, url, { wait = 700, timeout = 60000, still = false } = {}) {
  const res = await page.goto(url, { waitUntil: 'networkidle2', timeout }).catch(() => null);
  await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
  await pictures(page);
  await new Promise(r => setTimeout(r, wait));
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
  if (still) await settle(page);
  return res;
}

// Every picture on the page, drawn.
//
// `networkidle2` lets two requests still be in flight and says nothing about decoding, so
// a page whose photographs had arrived but not yet been painted was captured without them:
// the board showed a food list with its thumbnails in the live frame and the same list with
// empty wells in its picture, which reads as the design being wrong rather than the picture
// being early.
//
// Each image is waited on by itself and the wait is capped, because one that never loads
// must not hold the whole page: what it ends as is a missing picture either way, and that
// is the honest thing to draw.
export async function pictures(page, ms = 8000) {
  await page.evaluate(limit => {
    // A lazy image below the fold is never fetched in a window nobody scrolls, so it is
    // asked for now: the picture is of the whole page, and the wait is for real loads.
    for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
    const shots = [...document.images].filter(img => !img.complete || !img.naturalWidth);
    if (!shots.length) return;
    return Promise.race([
      Promise.all(shots.map(img => new Promise(done => {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }))),
      new Promise(done => setTimeout(done, limit))
    ]);
  }, ms).catch(() => {});
  // Decoded, not merely fetched: an image that has loaded is still not on the screen until
  // the browser has turned it into pixels.
  //
  // Capped as well. A lazy image below the fold is never fetched, so its `decode()` never
  // settles, and a Next.js page lazy-loads every image by default: the wait had no end,
  // the drawing lane it held never came back, and with both lanes held no web frame on
  // the board ever got a picture and every one ran live instead.
  await page.evaluate(limit => Promise.race([
    Promise.all([...document.images]
      .filter(img => img.complete && img.naturalWidth)
      .map(img => (img.decode ? img.decode().catch(() => {}) : null))),
    new Promise(done => setTimeout(done, limit))
  ]), Math.min(ms, 3000)).catch(() => {});
}

// Waiting until the page is the page, and not the thing it shows on the way there.
//
// A site with a loader, a splash or a curtain is drawn and then, a few seconds on, drawn
// again as itself, and a picture or a map of elements taken in between is of the loader.
// So: wait for the page to hold still (its height and the number of things in it
// unchanged for a while) and for nothing fixed to be laid over most of the window. A page
// that never does is read anyway after a while, because what is on it then is the answer.
export async function settle(page, { max = 12000, hold = 700, step = 200 } = {}) {
  const began = Date.now();
  let last = '';
  let since = Date.now();
  while (Date.now() - began < max) {
    const state = await page.evaluate(() => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      let covered = 0;
      for (const el of document.body ? document.body.querySelectorAll('*') : []) {
        const s = getComputedStyle(el);
        if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) continue;
        const b = el.getBoundingClientRect();
        if (b.width * b.height >= w * h * 0.8) { covered = 1; break; }
      }
      return `${document.documentElement.scrollHeight}|${document.getElementsByTagName('*').length}|${covered}`;
    }).catch(() => '');
    const covered = state.endsWith('|1');
    if (state !== last) { last = state; since = Date.now(); }
    if (!covered && Date.now() - since >= hold) return;
    await new Promise(r => setTimeout(r, step));
  }
}

export async function stopChrome() {
  clearTimeout(closing);
  const open = app;
  app = null;
  if (open) await open.close().catch(() => {});
}
