// Exporting a frame as a picture.
//
// The frame is a page a dev server is already serving, so the honest way to turn it into
// a file is to let a browser draw it: the same engine that drew what is on the board,
// rather than a second renderer that would disagree with it.
//
// puppeteer-core drives the Chrome that is already on this machine, so nothing is
// downloaded and every setting a person would want is one option: the pixel density, the
// format, the background, the quality, and whether to take the frame or the whole page.

import fs from 'node:fs';
import path from 'node:path';
import { findBrowser, withPage, brokenPage, holdStill } from './chrome.js';

// Which browser draws it is decided in chrome.js now, where the one shared browser is
// started; this still answers for anything that asks here.
export { findBrowser } from './chrome.js';

export const FORMATS = ['png', 'jpeg', 'webp', 'pdf'];

const clamp = (n, lo, hi, fallback) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
};

// Everything the caller may choose, with what it falls back to.
export function settings(given = {}) {
  const format = FORMATS.includes(given.format) ? given.format : 'png';
  return {
    format,
    scale: clamp(given.scale, 1, 4, 2),
    quality: clamp(given.quality, 10, 100, 92),
    // 'page' keeps what the page itself draws, 'white' puts white behind it, and
    // 'transparent' keeps nothing behind it, which only png and webp can carry.
    background: ['page', 'white', 'transparent'].includes(given.background) ? given.background : 'page',
    whole: !!given.whole,
    name: String(given.name || 'frame').replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'frame'
  };
}

// Drawn on the shared browser, in a page of its own with its cache off: the browser
// stays alive between jobs, and a picture of a page has to be of the page as it is now,
// never of a stylesheet kept from the last time something drew it. Each export sets its
// own pixel density on its own page, so two exports at different scales never meet.
export async function shoot({ url, width, height, dir, ...given }) {
  if (!findBrowser()) throw new Error('No Chrome, Chromium, Brave or Edge on this machine to draw the picture.');

  const o = settings(given);

  const w = Math.max(16, Math.round(width));
  const h = Math.max(16, Math.round(height));
  const ext = o.format === 'jpeg' ? 'jpg' : o.format;
  const stem = `${o.name}-${w}x${h}${o.scale > 1 ? `@${o.scale}x` : ''}`;
  fs.mkdirSync(dir, { recursive: true });

  let out = '';
  await withPage({ viewport: { width: w, height: h, deviceScaleFactor: o.scale }, fresh: true, limit: 120000 }, async page => {
    const res = await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    // A page that did not compile is drawn as the board's error card, and a picture of
    // that card is not an export of the frame: it was written to the Desktop looking like
    // a finished file. Refused, with what the card said.
    const broken = await brokenPage(page, res);
    if (broken) throw new Error(`Not exported. ${broken}`);
    // A page that is still laying its type out is a page that exports wrong.
    await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
    if (o.background === 'white') {
      await page.addStyleTag({ content: 'html,body{background:#fff !important}' });
    }
    await holdStill(page);

    // The same frame exported again is the next version of it, not a file with a number
    // stuck on the end: v2, v3, so the newest one is obvious in a folder. Named only once
    // the page has drawn, so a refused export leaves no name taken.
    out = path.join(dir, `${stem}.${ext}`);
    let v = 2;
    while (fs.existsSync(out)) out = path.join(dir, `${stem}-v${v++}.${ext}`);

    if (o.format === 'pdf') {
      await page.pdf({
        path: out,
        width: `${w}px`,
        height: `${o.whole ? await fullHeight(page) : h}px`,
        printBackground: o.background !== 'transparent',
        pageRanges: '1'
      });
    } else {
      await page.screenshot({
        path: out,
        type: o.format,
        fullPage: o.whole,
        omitBackground: o.background === 'transparent' && o.format !== 'jpeg',
        ...(o.format === 'png' ? {} : { quality: Math.round(o.quality) })
      });
    }
  });

  const { size } = fs.statSync(out);
  return { file: out, bytes: size, ...o, width: w, height: h };
}

const fullHeight = page =>
  page.evaluate(() => Math.ceil(document.documentElement.scrollHeight)).catch(() => 0);

// A whole section, in the order the board shows it: one PDF with a page per screen, one
// picture of the section laid out as it is on the board, or a picture of each screen in
// a folder of its own. One page of the shared browser for all of them, because starting a
// browser per screen was most of the time a section took, and starting one per section
// was most of what was left.
export const SECTION_KINDS = ['pdf', 'sheet', 'images'];

export async function shootSection({ frames, dir, name, kind, format, scale, background, dark }) {
  if (!findBrowser()) throw new Error('No Chrome, Chromium, Brave or Edge on this machine to draw the pictures.');
  if (!frames.length) throw new Error('this section has no screens with a page to draw');
  const how = SECTION_KINDS.includes(kind) ? kind : 'pdf';
  const o = settings({ format: format === 'pdf' ? 'png' : format, scale, background, name });
  fs.mkdirSync(dir, { recursive: true });

  const next = (stem, ext) => {
    let out = path.join(dir, ext ? `${stem}.${ext}` : stem);
    let v = 2;
    while (fs.existsSync(out)) out = path.join(dir, ext ? `${stem}-v${v++}.${ext}` : `${stem}-v${v++}`);
    return out;
  };

  // A minute for the section and half of one for each screen in it, so a long section is
  // not cut off and a hung one still ends.
  return withPage({ fresh: true, limit: 60000 + frames.length * 30000 }, async page => {
    // Each screen drawn once, as a picture at the scale asked for.
    const shots = [];
    for (const f of frames) {
      const w = Math.max(16, Math.round(f.width));
      const h = Math.max(16, Math.round(f.height));
      await page.setViewport({ width: w, height: h, deviceScaleFactor: how === 'images' ? o.scale : Math.max(2, o.scale) });
      const res = await page.goto(f.url, { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => null);
      // One screen that did not compile is not drawn into the section as its error card.
      // The whole export is refused, naming the screen, because a deck with an error
      // slide in the middle is not a deck anybody can send.
      const broken = await brokenPage(page, res);
      if (broken) throw new Error(`Not exported: "${f.title || f.url}" is not drawn. ${broken}`);
      await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
      if (o.background === 'white') await page.addStyleTag({ content: 'html,body{background:#fff !important}' }).catch(() => {});
      // On the one-image sheet the screens sit on the sheet itself: the page's own white
      // behind a drawn phone read as a card round every one of them.
      const bare = how === 'sheet';
      if (bare) await page.addStyleTag({ content: 'html,body{background:transparent !important}' }).catch(() => {});
      await holdStill(page);
      const type = how === 'images' ? o.format : 'png';
      const buf = await page.screenshot({
        type,
        omitBackground: bare || (how === 'images' && o.background === 'transparent' && type !== 'jpeg'),
        ...(type === 'png' ? {} : { quality: Math.round(o.quality) })
      });
      shots.push({ ...f, w, h, buf, type });
    }

    if (how === 'images') {
      const folder = next(o.name, '');
      fs.mkdirSync(folder, { recursive: true });
      let bytes = 0;
      shots.forEach((s, i) => {
        const ext = s.type === 'jpeg' ? 'jpg' : s.type;
        const stem = `${String(i + 1).padStart(2, '0')}-${String(s.title || 'screen').replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '')}`;
        const file = path.join(folder, `${stem}.${ext}`);
        fs.writeFileSync(file, s.buf);
        bytes += s.buf.length;
      });
      return { file: folder, bytes, count: shots.length, kind: how };
    }

    const src = s => `data:image/png;base64,${Buffer.from(s.buf).toString('base64')}`;
    const esc = t => String(t || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    if (how === 'pdf') {
      // A page per screen, each page the size of its screen.
      const html = `<!doctype html><html><head><style>
        html,body{margin:0;padding:0}
        ${shots.map((s, i) => `@page p${i}{size:${s.w}px ${s.h}px;margin:0} .p${i}{page:p${i};width:${s.w}px;height:${s.h}px}`).join('\n')}
        section{break-after:page;overflow:hidden} section:last-child{break-after:auto}
        img{display:block;width:100%;height:100%}
      </style></head><body>${shots.map((s, i) => `<section class="p${i}"><img src="${src(s)}"></section>`).join('')}</body></html>`;
      await page.setContent(html, { waitUntil: 'load' });
      const out = next(o.name, 'pdf');
      await page.pdf({ path: out, printBackground: true, preferCSSPageSize: true });
      return { file: out, bytes: fs.statSync(out).size, count: shots.length, kind: how };
    }

    // One picture of the section: the screens in a row, each with its name above it, on
    // the board's own colour, the way it looks when you fit the section.
    const gap = 64;
    const pad = 80;
    const label = 40;
    const tallest = Math.max(...shots.map(s => s.h));
    const width = pad * 2 + shots.reduce((n, s) => n + s.w, 0) + gap * (shots.length - 1);
    const height = pad * 2 + label + tallest;
    const bg = dark ? '#141618' : '#f4f5f7';
    const ink = dark ? '#c9ced4' : '#3a3f45';
    const html = `<!doctype html><html><head><style>
      html,body{margin:0;background:${bg}}
      .row{display:flex;gap:${gap}px;padding:${pad}px;align-items:flex-start}
      figure{margin:0}
      figcaption{height:${label}px;font:600 20px/1 -apple-system,system-ui,sans-serif;color:${ink};white-space:nowrap}
      img{display:block}
    </style></head><body><div class="row">${shots.map(s => `<figure><figcaption>${esc(s.title)}</figcaption><img src="${src(s)}" width="${s.w}" height="${s.h}"></figure>`).join('')}</div></body></html>`;
    await page.setViewport({ width: Math.round(width), height: Math.round(height), deviceScaleFactor: Math.min(2, o.scale) });
    await page.setContent(html, { waitUntil: 'load' });
    const out = next(o.name, 'png');
    await page.screenshot({ path: out, type: 'png' });
    return { file: out, bytes: fs.statSync(out).size, count: shots.length, kind: how };
  });
}
