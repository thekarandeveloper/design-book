// What a page's styles have got wrong before, asked of a real board server.
//
//   node tools/styletest.mjs
//
// Holds KNOWN-ISSUES 10 (a page's styles one edit behind its markup in every render and
// export), 5 (one page's global styles reaching every other frame) and 11 (a page that does
// not compile saying only "Error", and a page unable to import the project's own packages).
// Each was found on a real board and none of them showed in a test that edited only a
// <style>, or rendered only one page, so these do both.

import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { findBrowser } from './export.js';
import { holdStill } from './chrome.js';

// A free port, asked for rather than fixed: Vite moves to the next port when one is taken,
// and a fixed one ended up talking to some other board's server.
import net from 'node:net';
const PORT = await new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const app = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'styles-')));
const studio = path.join(temp, '.designbook');
for (const d of ['pages', 'parts']) fs.mkdirSync(path.join(studio, d), { recursive: true });
fs.writeFileSync(path.join(temp, 'Board.designbook'), JSON.stringify({ sections: [] }));
fs.writeFileSync(path.join(temp, 'package.json'), '{}');
fs.mkdirSync(path.join(temp, 'node_modules', 'fakefont'), { recursive: true });
fs.writeFileSync(path.join(temp, 'node_modules', 'fakefont', 'package.json'), JSON.stringify({ name: 'fakefont', main: 'index.css' }));
fs.writeFileSync(path.join(temp, 'node_modules', 'fakefont', 'index.css'), '.f{color:rgb(7, 7, 7)}');

const page = path.join(studio, 'pages', '01-a.astro');
const part = path.join(studio, 'parts', 'Box.astro');
const pageBody = (c, words) => `---
import Screen from '@kit/base/Screen.astro';
import Box from '@board/parts/Box.astro';
---
<Screen title="A" width={393} height={852} bezel={false}><div class="a">${words}</div><Box words="${words}" /></Screen>
<style>:global(:root){--tint:rgb(1, 2, 3)} .a{background:${c};height:40px}</style>
`;
const partBody = c => `---\nconst { words } = Astro.props;\n---\n<div class="b">${'{words}'}</div>\n<style>.b{background:${c};height:40px}</style>\n`;
fs.writeFileSync(page, pageBody('rgb(255, 0, 0)', 'one'));
fs.writeFileSync(part, partBody('rgb(0, 0, 255)'));
fs.writeFileSync(path.join(studio, 'pages', '02-b.astro'), `---
import Screen from '@kit/base/Screen.astro';
---
<Screen title="B" width={393} height={852} bezel={false}><div class="t">b</div></Screen>
<style>:global(:root){--tint:rgb(4, 5, 6)} .t{color:var(--tint)}</style>
`);
fs.writeFileSync(path.join(studio, 'pages', '05-glow.astro'), `---
import Screen from '@kit/base/Screen.astro';
---
<Screen title="G" width={393} height={852} bezel={false}><div class="g">glow</div><p class="w">words</p></Screen>
<style>.g{animation:glow 2s infinite} @keyframes glow{0%{opacity:0}50%{opacity:1}100%{opacity:0}}
.w{color:#fff;background:linear-gradient(var(--deep, #111), #222)}</style>
`);
fs.writeFileSync(path.join(studio, 'pages', '03-broken.astro'), `---\nimport 'not-a-package-anywhere';\n---\n<div>x</div>\n`);
fs.writeFileSync(path.join(studio, 'pages', '04-font.astro'), `---\nimport 'fakefont';\nimport Screen from '@kit/base/Screen.astro';\n---\n<Screen title="F" width={393} height={852} bezel={false}><div class="f">x</div></Screen>\n`);

const proc = spawn(process.execPath, [path.join(app, 'node_modules/vite/bin/vite.js')], {
  cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, STUDIO_ROOT: studio, REPO_ROOT: temp, STUDIO_PORT: String(PORT), STUDIO_HISTORY: 'off' }
});
proc.stdout.on('data', () => {}); proc.stderr.on('data', () => {});
const wait = ms => new Promise(r => setTimeout(r, ms));
const url = p => `http://localhost:${PORT}/@studio/astro/${p}`;
const { default: puppeteer } = await import('puppeteer-core');
const style = (p, sel, prop) => p.evaluate((s, k) => {
  const e = document.querySelector(s); return e ? getComputedStyle(e)[k] : 'missing';
}, sel, prop);
// What an export or a check sees: a browser of its own, opening the page cold.
const cold = async (name, sel, prop) => {
  const b = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const p = await b.newPage();
    await p.goto(url(name), { waitUntil: 'networkidle2', timeout: 60000 });
    await wait(300);
    return await style(p, sel, prop);
  } finally { await b.close(); }
};

let pass = 0, fail = 0;
const ok = (what, good, detail = '') => { (good ? pass++ : fail++); console.log(`  ${good ? 'ok  ' : 'FAIL'}  ${what}${good || !detail ? '' : '\n          ' + detail}`); };

try {
  for (let i = 0; i < 60; i++) { try { await fetch(`http://localhost:${PORT}/__api/studio`); break; } catch (_) { await wait(1000); } }
  // The board: the page open with its live-reload socket, the way the editor has it.
  const board = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  const live = await board.newPage();
  await live.goto(url('01-a'), { waitUntil: 'networkidle2', timeout: 60000 });

  for (const [i, c] of [[1, 'rgb(0, 128, 0)'], [2, 'rgb(128, 0, 128)']]) {
    fs.writeFileSync(page, pageBody(c, 'edit ' + i));
    fs.writeFileSync(part, partBody(c.replace('rgb(', 'rgb(9, ').replace(/, \d+\)$/, ')')));
    await wait(3000);
    const want = c.replace('rgb(', 'rgb(9, ').replace(/, \d+\)$/, ')');
    ok(`markup and style changed together (${i}): a cold render has the page's new style`, (await cold('01-a', '.a', 'backgroundColor')) === c);
    ok(`and the part's new style`, (await cold('01-a', '.b', 'backgroundColor')) === want);
    // Live reload can miss a change (the board reloads a frame itself for that); what must
    // never happen is a reload drawing the old styles, which is what the fault was.
    await live.reload({ waitUntil: 'networkidle2' });
    const seen = await live.evaluate(() => { const e = document.querySelector('.a'); return e ? [e.textContent, getComputedStyle(e).backgroundColor, document.querySelectorAll('style[data-vite-dev-id]').length] : 'missing'; }).catch(e => 'gone: ' + e.message);
    ok(`and so does the open board once it reloads`, seen[1] === c, JSON.stringify(seen) + ' want ' + c);
  }
  await board.close();

  await cold('01-a', '.a', 'color');
  ok("a page's :root is its own once another page has been drawn", (await cold('02-b', '.t', 'color')) === 'rgb(4, 5, 6)');
  const html = await (await fetch(url('02-b'))).text();
  ok('and it is not sent the other page\'s styles at all', !html.includes('pages/01-a.astro?astro'));

  const broken = await (await fetch(url('03-broken'))).text();
  ok('a page that does not compile says why', /not-a-package-anywhere/.test(broken), broken.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200));
  ok('a page can import a package the project has installed', (await cold('04-font', '.f', 'color')) === 'rgb(7, 7, 7)');

  {
    const b = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
    const p = await b.newPage();
    await p.goto(url('05-glow'), { waitUntil: 'networkidle2' });
    await holdStill(p);
    const o = Number(await style(p, '.g', 'opacity'));
    ok('a looping animation is photographed where it shows, not at its invisible start', o > 0.9, `opacity ${o}`);
    await b.close();
  }
  const checked = await (await fetch(`http://localhost:${PORT}/__api/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: 'pages/05-glow.astro' }) })).json();
  const c = checked.checks && checked.checks['exp:05-glow'];
  ok('a check answers for a frame named by its file', !!c && !c.failed, JSON.stringify(checked).slice(0, 300));
  ok('and white words on a gradient ground are not called unreadable', !!c && !(c.issues || []).some(i => i.kind === 'contrast' && i.severity === 'bad'),
    JSON.stringify((c && c.issues) || []).slice(0, 300));
} finally {
  proc.kill('SIGTERM');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
