// The kit, whole pages, targets and the check, asked of a real board server on a website.
//
//   node tools/kittest.mjs
//
// The first line is the one that matters most: a board server has to start. Every piece can
// pass on its own while the server does not run at all, because Vite bundles the plugin
// before running it and a bundle breaks things a plain import does not. That was shipped once.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';

const PORT = await new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const app = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')));
const studio = path.join(temp, '.designbook');
fs.mkdirSync(path.join(studio, 'pages'), { recursive: true });
fs.mkdirSync(path.join(temp, 'src'));
fs.writeFileSync(path.join(temp, 'Board.designbook'), JSON.stringify({ sections: [], history: 'off' }));
fs.writeFileSync(path.join(temp, 'package.json'), '{}');
fs.writeFileSync(path.join(temp, 'src', 'app.css'), ':root{--brand:#7a1fa2;--background:#fffdf8;--foreground:#1d1420;--card:#ffffff;--border:#e5dccf;--radius:6px}\n.dark{--brand:#c98be0;--background:#120d14;--foreground:#f5eef7;--card:#1c1520;--border:#34293a}\n');
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: temp, encoding: 'utf8' }).trim();
git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'start');

const proc = spawn(process.execPath, [path.join(app, 'node_modules/vite/bin/vite.js')], {
  cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, STUDIO_ROOT: studio, REPO_ROOT: temp, CANVAS_FILE: path.join(temp, 'Board.designbook'), STUDIO_PORT: String(PORT) }
});
let log = '';
proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });

let passed = 0; let failed = 0;
const ok = (what, good, detail = '') => {
  if (good) { passed++; console.log(`  ok    ${what}`); } else { failed++; console.log(`  FAIL  ${what}${detail ? `\n          ${detail}` : ''}`); }
};
const done = () => {
  proc.kill();
  try { fs.rmSync(temp, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
};
setTimeout(() => { ok('finished within 80 seconds', false, log.slice(-600)); done(); }, 80000).unref();

const api = async (route, body, method) => {
  const res = await fetch(`http://localhost:${PORT}/__api/${route}`, body === undefined ? {} : { method: method || 'POST', body: JSON.stringify(body) });
  const text = await res.text();
  let data = text; try { data = JSON.parse(text); } catch (_) {}
  return { status: res.status, data };
};
let up = false;
for (let i = 0; i < 100 && !up && proc.exitCode === null; i++) {
  up = await api('studio').then(r => r.status === 200, () => false);
  if (!up) await new Promise(r => setTimeout(r, 200));
}
ok('a board server starts', up, log.slice(-600));
if (!up) done();

const kit = (await api('kit?format=json')).data;
const files = fs.readdirSync(path.join(app, 'astro-kit'), { recursive: true }).filter(f => /[\\/]\w+\.astro$/.test(f));
ok('every kit part is listed', kit.components.length === files.length, `${kit.components.length} of ${files.length}`);
ok('and each says what it is', kit.components.every(c => c.about), kit.components.filter(c => !c.about).map(c => c.use).join(', '));

const recipes = Object.keys(kit.recipes);
const made = (await api('compose', { pages: recipes.map(recipe => ({ recipe, title: recipe })) })).data;
ok(`all ${recipes.length} recipes make a page that compiles`, made.ok && made.pages.length === recipes.length, JSON.stringify((made.pages || []).filter(p => !p.ok)) + (made.error || ''));
ok('and no part answers a prop it does not have', (made.pages || []).every(p => !p.warnings.length), JSON.stringify((made.pages || []).flatMap(p => p.warnings)));

const before = fs.readdirSync(path.join(studio, 'pages')).length;
const bad = await api('compose', { pages: [{ title: 'Good', recipe: 'landing' }, { title: 'Bad', blocks: [{ use: 'web/WebHero', props: { titel: 'x' } }, { use: 'web/Nothing' }] }] });
ok('a wrong prop and a wrong part are both said at once', bad.status === 400 && bad.data.errors.length >= 2, JSON.stringify(bad.data));
ok('and nothing was written', fs.readdirSync(path.join(studio, 'pages')).length === before);

const first = made.pages[0];
const again = (await api('compose', { page: first.id, title: 'x', recipe: 'pricing' })).data;
ok('filling a frame keeps the old page in the trash', again.trashed && fs.existsSync(path.join(studio, again.trashed)), JSON.stringify(again));

const sys = (await api('system')).data;
ok('the project\'s own action colour is found', sys.light.primary === '#7a1fa2', JSON.stringify(sys.light));
const set = (await api('system', { role: 'primary', value: '#0b5fff' }, 'PUT')).data;
ok('one set by hand wins', set.light.primary === '#0b5fff');
await api('system', { role: 'primary', value: '' }, 'PUT');
ok('and is given back', (await api('system')).data.light.primary === '#7a1fa2');
ok('a role that is not a colour is refused', (await api('system', { role: 'primary', value: 'red;}' }, 'PUT')).status === 400);

ok('a target nobody offers is refused by name', (await api('targets', { goal: 'premium' }, 'PUT')).status === 400);
const aim = (await api('targets', { goal: 'marketing', priorities: ['cost', 'conversion'], motion: 'none', action: 'Start free' }, 'PUT')).data;
ok('targets are kept, in order', aim.targets.priorities.join() === 'cost,conversion' && JSON.parse(fs.readFileSync(path.join(temp, 'Board.designbook'), 'utf8')).targets.goal === 'marketing');
let rules = '';
for (let i = 0; i < 40 && !/It has to: get sign ups/.test(rules); i++) { await new Promise(r => setTimeout(r, 150)); try { rules = fs.readFileSync(path.join(studio, 'CLAUDE.md'), 'utf8'); } catch (_) {} }
ok('agents are told them', /It has to: get sign ups/.test(rules) && /1\. Cheap to build/.test(rules));
ok('and the project\'s colours by what they are for', /--db-primary: #7a1fa2/.test(rules));

fs.writeFileSync(path.join(studio, 'pages', '90-off.astro'), `---
import Screen from '@kit/base/Screen.astro';
import Chart from '@kit/base/Chart.astro';
---
<Screen title="Off" device="web"><h1 style="color:#ff00aa">Pink words</h1><Chart data={[{ label: 'Mon', value: 3 }, { label: 'Tue', value: 5 }]} /></Screen>
`);
await new Promise(r => setTimeout(r, 500));
const looked = JSON.stringify((await api('check', { page: 'exp:90-off' })).data);
if (/No Chrome|no browser/i.test(looked)) console.log('  skip  the check (no browser on this machine)');
else {
  ok('a colour from outside the system is reported', /#ff00aa/.test(looked), looked.slice(0, 400));
  ok('a page without the one action is reported', /Start free/.test(looked));
  ok('the words of a chart are not measured against themselves', !/"what":"(Mon|Tue)"/.test(looked), looked.slice(0, 600));
}
ok('a frame is found by the name it was given', (await api('frame/rename', { page: 'landing', title: 'Front' })).status === 200);
ok('with history off nothing was committed', git('rev-list', '--count', 'HEAD') === '1');
done();
