// How tall a page really is.
//
// The board needs this to give a frame the height of what is in it. It used to be done
// by copying the page into a hidden iframe and asking it, which cannot work for a page
// that draws itself after it loads: served from another address its own scripts never
// settle, and the answer comes back as one screenful.
//
// So the page is drawn, in the same headless browser that checks and exports a frame,
// at the address the board shows it at. What that browser says is what a person would
// see, because it is the same engine drawing the same page.

import { withPage, stopChrome } from './chrome.js';

// Seventy five seconds at most, all of it: the reading below stops at thirty, and the load
// it waits for at sixty. A page that never loads ends there, so a frame waiting on its
// height is told an answer rather than waiting for ever.
export async function measureHeight({ url, width = 1440, viewport = 900, onHeight }) {
  return withPage({
    viewport: {
      width: Math.max(200, Math.round(width)),
      height: Math.max(400, Math.round(viewport)),
      deviceScaleFactor: 1
    },
    limit: 75000
  }, async page => {
    const read = () => page.evaluate(() => Math.max(
      document.documentElement.scrollHeight,
      document.body ? document.body.scrollHeight : 0
    )).catch(() => 0);

    // Read while it loads, not after. Waiting for the network to go quiet, every picture
    // to arrive and the page to hold still took most of a minute on a long page, and the
    // frame sat at its old height the whole time. Now each height the page reaches on
    // the way is told as it is reached, so the frame grows as the content comes in, and
    // the answer is the height once it has stopped growing.
    let height = 0;
    const tell = h => {
      if (h > height) { height = h; if (onHeight) try { onHeight(height); } catch (_) {} }
    };
    const loading = page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch(() => null);
    let done = false;
    loading.then(() => { done = true; });
    const began = Date.now();
    let since = Date.now();
    let last = 0;
    // Lazy pictures are asked for at once, so the height they add arrives with the rest.
    const eager = () => page.evaluate(() => {
      for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
    }).catch(() => {});
    while (Date.now() - began < 30000) {
      await new Promise(r => setTimeout(r, 250));
      await eager();
      const h = await read();
      tell(h);
      if (h !== last) { last = h; since = Date.now(); }
      // Stopped: loaded, and no taller for a second and a half.
      if (done && Date.now() - since >= 1500) break;
    }
    await loading;

    // Whether the page is wider than the frame it sits in, which is a horizontal scrollbar
    // for anybody looking at it. Taller than the frame is what a screen is for; wider is
    // something that does not fit. `clipped` says the page hides it rather than scrolls it,
    // which is the same mistake with the evidence removed.
    const across = await page.evaluate(() => {
      const root = document.documentElement;
      const body = document.body;
      const mode = getComputedStyle(root).overflowX !== 'visible'
        ? getComputedStyle(root).overflowX
        : (body ? getComputedStyle(body).overflowX : 'visible');
      const by = Math.max(root.scrollWidth, body ? body.scrollWidth : 0) - root.clientWidth;
      return { by: Math.round(by), clipped: mode === 'hidden' || mode === 'clip' };
    }).catch(() => ({ by: 0, clipped: false }));

    return { height: Math.round(height), wide: across.by > 1 ? across.by : 0, clipped: across.clipped };
  });
}

export const stopMeasuring = stopChrome;
