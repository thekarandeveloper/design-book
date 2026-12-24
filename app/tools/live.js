// A live source: the project's own dev server, shown on the canvas.
//
// Re-drawing somebody's site as canvas components only ever produces an approximation,
// and an approximation is worse than nothing because it looks authoritative while being
// wrong. So the canvas runs the real thing instead: the project's own dev server, with
// its own framework and its own styles, and puts each of its routes in a frame.
//
// Editing the source hot-reloads the frame, because it is that dev server doing the
// reloading and not us.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NEXT_ROUTE } from './next-route.js';
import { boardRoutes } from './board.js';

export class LiveSource {
  constructor({ cwd, command, port, log }) {
    this.cwd = cwd;
    this.command = command;
    this.wantedPort = port || 0;
    this.log = log || (() => {});
    this.proc = null;
    this.port = 0;
    this.printedPort = 0;
    // Every localhost address this command printed, in the order it printed them. One is
    // not enough: see the exit handler.
    this.printedPorts = [];
    this.status = 'idle';
    this.external = false;
    this.output = [];
  }

  get url() { return this.port ? `http://localhost:${this.port}` : ''; }

  start() {
    if (this.proc || !this.command) return Promise.resolve(this.port);
    if (!fs.existsSync(this.cwd)) {
      this.status = 'missing';
      this.log(`[live] no such folder: ${this.cwd}`);
      return Promise.resolve(0);
    }
    if (!fs.existsSync(path.join(this.cwd, 'node_modules'))) {
      this.status = 'no-install';
      this.log(`[live] ${this.cwd} has no node_modules. Run its install first.`);
      return Promise.resolve(0);
    }

    this.status = 'starting';
    this.log(`[live] ${this.command} in ${this.cwd}`);

    return new Promise(resolve => {
      // The same widened PATH, so `npm run dev` works however the editor was launched.
      const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
      const PATH = [...new Set([...(process.env.PATH || '').split(':').filter(Boolean), ...extra])].join(':');
      // The board itself runs as node inside the editor's binary, and that is ours alone:
      // the project's dev server is started as a plain command and never told it.
      const env = { ...process.env, PATH };
      delete env.ELECTRON_RUN_AS_NODE;
      const proc = spawn(this.command, { cwd: this.cwd, shell: true, env });
      this.proc = proc;

      let settled = false;
      const done = port => {
        if (settled) return;
        settled = true;
        this.port = port;
        this.status = port ? 'running' : 'failed';
        resolve(port);
      };

      const onData = chunk => {
        const text = String(chunk);
        this.output.push(text);
        if (this.output.length > 200) this.output.shift();
        this.log(text.replace(/\s+$/, ''));
        // Every dev server announces itself with a localhost URL sooner or later.
        const m = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/);
        // Kept whether or not this is the first answer: the port it printed is the one
        // to attach to even when the process then exits.
        if (m) {
          const port = Number(m[1]);
          this.printedPort = port;
          if (!this.printedPorts.includes(port)) this.printedPorts.push(port);
          done(port);
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      // Exiting does not always mean gone. Several dev servers (Astro among them) detect
      // that one is already running, print its URL and exit straight away. The port it
      // printed is the right answer, so it is kept whenever something still answers on
      // it, and this canvas simply attaches to the server that was already there.
      proc.on('exit', async code => {
        this.proc = null;
        // Whichever of the addresses it printed actually answers, newest first.
        //
        // One port was not enough. Next, told its port is taken, prints the port it was
        // going to use, says Ready, and only then works out that another dev server
        // owns the project and prints THAT one before exiting. So the first address is
        // the one that never came up and the last is the one to attach to; taking the
        // first left the board with a dead port and every live frame empty, which is
        // what "the board will not open in this project" turned out to be.
        const tried = [...new Set([...this.printedPorts].reverse().concat(this.port || []))]
          .filter(Boolean);
        for (const port of tried) {
          if (!(await answersSoon(port))) continue;
          this.external = true;
          this.port = port;
          this.status = 'running';
          this.log(`[live] attached to the dev server already on ${this.url}`);
          return done(port);
        }
        this.log(`[live] exited with ${code}`);
        this.port = 0;
        this.status = 'stopped';
        done(0);
      });

      setTimeout(() => {
        if (!settled) {
          this.status = 'slow';
          this.log('[live] no URL printed after 60s');
          done(this.wantedPort || 0);
        }
      }, 60000);
    });
  }

  stop() {
    // A server that was already running is not ours to stop.
    if (this.external) { this.proc = null; return; }
    if (this.proc) { try { this.proc.kill(); } catch (_) {} }
    this.proc = null;
    this.port = 0;
    this.status = 'stopped';
  }
}

// What the project serves, read from how it is laid out. Every framework worth
// supporting puts its routes in the filesystem, which is the only reason this is
// possible without running it.
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.astro', '.output']);

export function discoverRoutes(cwd) {
  const found = [];
  const next = usesNext(cwd);

  // Astro and SvelteKit-style: src/pages
  found.push(...fromDir(path.join(cwd, 'src', 'pages'), /\.(astro|md|mdx|html)$/, name =>
    name.replace(/\.(astro|md|mdx|html)$/, '')));

  // Next, app router: a folder with a page file is a route, and the route is the FOLDER.
  // Returning nothing here made every page.tsx in the tree the one route `/`, so a site
  // of twenty pages came up as a board of one.
  //
  // `app` or `src/app`: Next accepts either, and a project that chose the second one was
  // coming up as a board of no routes at all.
  for (const app of ['app', path.join('src', 'app')]) {
    found.push(...fromDir(path.join(cwd, app), /^page\.(jsx?|tsx?|mdx)$/, rel => appSlug(path.dirname(rel))));
  }

  // Next, pages router, at the root or under src. Under src only when the project is a
  // Next one: an Astro site keeps endpoints such as rss.xml.ts in src/pages, and those
  // are not screens.
  const pagesRouter = [path.join(cwd, 'pages'), ...(next ? [path.join(cwd, 'src', 'pages')] : [])];
  for (const root of pagesRouter) {
    found.push(...fromDir(root, /\.(jsx?|tsx?|mdx)$/, name => {
      const bare = name.replace(/\.(jsx?|tsx?|mdx)$/, '');
      // An api folder answers with data, not a page.
      return bare.split('/')[0] === 'api' ? '[api]' : bare;
    }));
  }

  const routes = [...new Set(found)]
    // A dynamic segment cannot be opened without a value, and a private file is not a
    // route at all.
    .filter(r => !r.includes('[') && !r.includes('(') && !r.split('/').some(s => s.startsWith('_')))
    // An error page is not somewhere you navigate to: in dev it answers with the
    // framework's own overlay rather than the site's, so it only ever shows the wrong
    // thing on the board.
    .filter(r => !/^\/(404|500)$/.test(r))
    .sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)));

  return routes;
}

// The address a folder of a Next app router is served at. A group, `(marketing)`, and a
// parallel slot, `@modal`, are folders for the source and not part of the address, so
// `app/(marketing)/about/page.tsx` is `/about`. An intercepting route, `(.)photo`, is not
// an address anybody opens, so it is marked to be dropped.
function appSlug(dir) {
  const segs = dir === '.' ? [] : dir.split('/');
  if (segs.some(seg => /^\(\.+\)/.test(seg))) return '[intercepted]';
  return segs.filter(seg => !/^\(.*\)$/.test(seg) && !seg.startsWith('@')).join('/');
}

function usesNext(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    return !!({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).next;
  } catch (_) { return false; }
}

function fromDir(root, filePattern, toSlug) {
  if (!exists(root)) return [];
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
        walk(full, depth + 1);
        continue;
      }
      if (!filePattern.test(entry.name)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      const slug = toSlug(rel);
      const parts = slug.split('/').filter(Boolean).filter(p => p !== 'index');
      out.push('/' + parts.join('/'));
    }
  };
  walk(root, 0);
  return out;
}

const exists = p => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };

// Asked more than once, and patiently. A dev server that has just been handed a cold
// page compiles it before it answers, and a single short probe times out on a big one:
// the port is then thrown away and the board comes up empty with nothing to say why.
async function answersSoon(port, tries = 4) {
  for (let i = 0; i < tries; i++) {
    if (await answers(port)) return true;
    await new Promise(r => setTimeout(r, 600));
  }
  return false;
}

// GET rather than HEAD, and every address family: several dev servers answer GET and
// ignore HEAD, and a few (Astro among them) bind IPv6 only, so 127.0.0.1 is refused
// while localhost works.
function answers(port) {
  return Promise.all(['localhost', '127.0.0.1', '::1'].map(host => try1(host, port)))
    .then(results => results.some(Boolean));
}

function try1(host, port) {
  return new Promise(resolve => {
    let req;
    try {
      req = http.request({ host, port, path: '/', method: 'GET', timeout: 12000 }, res => {
        res.resume();
        resolve(true);
      });
    } catch (_) { return resolve(false); }
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

// A route reads better as a name than as a path.
export function routeTitle(route) {
  if (route === '/') return 'Home';
  return route
    .split('/')
    .filter(Boolean)
    .pop()
    .replace(/[-_]/g, ' ')
    .replace(/^\w/, c => c.toUpperCase());
}

// The file behind a route, so the canvas can open the right thing to edit and hand the
// right thing to Claude. Probed rather than parsed: the layouts differ per framework but
// the candidates are few.
//
// Every place a framework keeps a page is a candidate, and each in every extension that
// framework reads. `src/app` and `src/pages` were missing for Next, so a Next project with
// a src folder had no file for any frame and the rules said `unknown` for all of them.
const REACTISH = ['tsx', 'jsx', 'ts', 'js', 'mdx'];
const ASTROISH = ['astro', 'md', 'mdx', 'html'];

export function routeSource(cwd, route) {
  const slug = route === '/' ? '' : String(route).replace(/^\/+|\/+$/g, '');
  const name = slug || 'index';
  const under = slug ? slug + '/' : '';
  const candidates = [
    ...ASTROISH.map(e => `src/pages/${name}.${e}`),
    ...ASTROISH.map(e => `src/pages/${name}/index.${e}`),
    ...REACTISH.map(e => `app/${under}page.${e}`),
    ...REACTISH.map(e => `src/app/${under}page.${e}`),
    ...REACTISH.map(e => `pages/${name}.${e}`),
    ...REACTISH.map(e => `pages/${name}/index.${e}`),
    ...REACTISH.map(e => `src/pages/${name}.${e}`),
    ...REACTISH.map(e => `src/pages/${name}/index.${e}`),
    ...['vue', 'svelte'].map(e => `src/pages/${name}.${e}`)
  ];
  for (const rel of candidates) {
    if (isFile(path.join(cwd, rel))) return rel;
  }
  // A route inside a group cannot be probed, because the group's name is the project's
  // own: `app/(marketing)/about/page.tsx` is `/about`. The app folders are read once and
  // every page in them filed under the address it serves.
  const grouped = appPages(cwd).get('/' + slug);
  if (grouped) return grouped;
  for (const rel of [`${name}.html`, 'index.html']) {
    if (isFile(path.join(cwd, rel))) return rel;
  }
  return '';
}

const isFile = p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };

// The page files of a Next app router by the address each serves. Held for a few seconds:
// the board asks for every route's file each time it lists its pages, and one walk serves
// the whole list.
let appCache = { at: 0, cwd: '', value: new Map() };
function appPages(cwd) {
  const now = Date.now();
  if (appCache.cwd === cwd && now - appCache.at < 3000) return appCache.value;
  const value = new Map();
  for (const app of ['app', 'src/app']) {
    const root = path.join(cwd, app);
    if (!exists(root)) continue;
    const walk = (dir, depth) => {
      if (depth > 8) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
          walk(full, depth + 1);
          continue;
        }
        if (!/^page\.(tsx|jsx|ts|js|mdx)$/.test(entry.name)) continue;
        const rel = path.relative(cwd, full).split(path.sep).join('/');
        const at = '/' + appSlug(path.relative(root, dir).split(path.sep).join('/') || '.');
        const route = at === '/' ? '/' : at.replace(/\/+$/, '');
        // The shortest file wins when two groups both claim an address, which Next itself
        // refuses to build, so the board only has to be consistent about it.
        if (!value.has(route) || rel.length < value.get(route).length) value.set(route, rel);
      }
    };
    walk(root, 0);
  }
  appCache = { at: now, cwd, value };
  return value;
}

// Which spelling of a route the project actually serves.
//
// Trailing slashes are a per-project decision (`trailingSlash: 'always'` in Astro,
// `trailingSlash: true` in Next, neither by default in most others) and getting it wrong
// turns every frame into that framework's 404 page. Rather than reading four different
// config formats and still being wrong, each route is asked for both ways.
//
// The answer has to be the same every time, because a frame's id is `live:` plus the
// spelling and the board file remembers ids. Taking whichever variant answered first did
// not do that: on a cold Next server `/about` was still compiling when `/about/` came back
// with its redirect, so every route came up with a slash and every frame lost its section
// and its size; warm, the same scan said `/about`. So, in this order:
//
//   1. the spelling the board file already uses, without asking anything;
//   2. the one without the slash, unless only the one with it reaches a 200 once its
//      redirects are followed (Astro's `trailingSlash: 'always'` is that case);
//   3. without the slash, when neither answered in time.
//
// And the whole thing has a deadline. A route still unasked when it runs out gets rule 3,
// so a board of a hundred cold routes opens in seconds rather than in minutes.
export async function resolveRoutes(baseUrl, routes, { known, boardFile, budget = 20000 } = {}) {
  const out = new Array(routes.length);
  const used = known ? new Set(known) : boardRoutes(readJsonQuiet(boardFile || defaultBoardFile()));
  const deadline = Date.now() + budget;

  const settle = async (route, at) => {
    // Our own route needs no asking: this board wrote it, at that spelling, and asking
    // for it means making the project render a whole screen to answer. On a board of a
    // hundred of them that is a minute of waiting to learn what we already know. The root
    // has one spelling, so it needs no asking either.
    if (route.startsWith(`/${NEXT_ROUTE}/`) || route === '/') { out[at] = route; return; }
    const bare = route.replace(/\/+$/, '') || '/';
    const slashed = bare + '/';
    if (used.has(bare) !== used.has(slashed)) { out[at] = used.has(bare) ? bare : slashed; return; }
    const left = deadline - Date.now();
    if (left < 500) { out[at] = bare; return; }
    const wait = Math.min(8000, left);
    const [plain, withSlash] = await Promise.all([reaches200(baseUrl + bare, wait), reaches200(baseUrl + slashed, wait)]);
    out[at] = !plain && withSlash ? slashed : bare;
  };

  // A few at a time. One at a time is a minute on a big board; all at once is a hundred
  // cold renders at a dev server that then answers none of them in time.
  const queue = routes.map((route, at) => () => settle(route, at));
  const runners = Array.from({ length: Math.min(6, queue.length) }, async () => {
    let next;
    while ((next = queue.shift())) await next();
  });
  await Promise.all(runners);
  return out;
}

// The board this server was started for, from the environment the extension (or the
// CLI) starts it with. Used only when the caller did not say which spellings it knows.
function defaultBoardFile() {
  if (process.env.CANVAS_FILE) return process.env.CANVAS_FILE;
  const root = process.env.STUDIO_ROOT;
  if (!root) return '';
  try {
    const folder = path.dirname(root);
    const boards = fs.readdirSync(folder).filter(f => f.endsWith('.designbook') && f !== path.basename(root));
    return boards.length === 1 ? path.join(folder, boards[0]) : '';
  } catch (_) { return ''; }
}

function readJsonQuiet(file) {
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

// Whether an address ends at a 200, following up to five redirects. A redirect on its own
// is not an answer: Next sends `/about/` to `/about` with a 308, and counting that as the
// page is what let the slash win on a cold server.
function reaches200(url, wait, hops = 5) {
  const until = Date.now() + wait;
  return new Promise(resolve => {
    let req;
    try {
      req = http.get(url, { timeout: Math.max(200, until - Date.now()) }, res => {
        res.resume();
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location && hops > 0) {
          let next;
          try { next = new URL(res.headers.location, url); } catch (_) { return resolve(false); }
          if (next.protocol !== 'http:') return resolve(false);
          const left = until - Date.now();
          if (left <= 0) return resolve(false);
          return resolve(reaches200(next.href, left, hops - 1));
        }
        resolve(code >= 200 && code < 300);
      });
    } catch (_) { return resolve(false); }
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
