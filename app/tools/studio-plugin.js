// The studio's dev-time server, as a Vite plugin.
//
// Everything it touches is a plain file inside the open repo's `studio/` folder: a screen
// is one file, a moodboard note is one line of JSON, the agent index is one generated
// file. Nothing lives in a database, so Claude reads and writes exactly what the editor
// reads and writes, in the repo it is already working in.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { LiveSource, discoverRoutes, routeTitle, routeSource, resolveRoutes } from './live.js';
import { readProject, readCustomProperties, groupTokens, writeCustomProperty, walkProject } from './project.js';
import {
  previewState, enablePreview, disablePreview, ROUTE as PREVIEW_ROUTE,
  writeExperimentRoute, removeExperimentRoute, experimentState, EXPERIMENT_ROUTE
} from './preview-route.js';
import { writeRules, rulesBody, boardKind, nativeHexes } from './rules.js';
import { shoot, findBrowser, shootSection } from './export.js';
import { check, CHECK_LIMIT } from './check.js';
import { readPalette } from './palette.js';
import { createBoard, boardRoutes } from './board.js';
import { runSetup } from './setup.js';
import { measureHeight, stopMeasuring } from './measure.js';
import { ensurePoster, readPoster, forgetPoster, cacheRoot } from './posters.js';
import {
  session as inspectSession, forgetSessions, scan as inspectScan, detail as inspectDetail,
  shotElement, shotRect, shotStates, shotSizes, shotAgain, sheetOf, auditElement, keepPicture, locate
} from './inspect.js';
import { snapshot as gitSnapshot, since as gitSince, restore as gitRestore } from './remember.js';
import { readNativeTokens, tokenCss, readFontFiles, fontCss } from './native.js';
import { createHistory } from './history.js';
import { kitText, readKit, readRecipes, composePage } from './kit.js';
import { cleanTargets, targetsFor, targetLines, targetOptions, targetsLine } from './targets.js';
import { ROLES, readWebTokens, webTokenCss, webFontCss } from './webtokens.js';
import { AstroSource, ASTRO_ROUTE, astroMeta as astroPageMeta } from './astro.js';
import { isScreenSize } from '../src/studio/frames.js';
import { createRequire } from 'node:module';

// Required, not imported. Vite bundles this file and everything it imports before running
// it, and a CommonJS file inside that bundle cannot ask for `node:fs`: the board server
// did not start at all.
const keepMode = createRequire(import.meta.url)('./keepmode.cjs');

const JSONH = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

const IMAGE = /\.(png|jpe?g|webp|avif|gif|svg)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v)$/i;
const LINK = /\.(url|webloc)$/i;

const VIRTUAL_CATALOG = 'virtual:studio-catalog';
const RESOLVED_CATALOG = '\0' + VIRTUAL_CATALOG;

export function studioPlugin({ appRoot, studioRoot, repoRoot, boardFile }) {
  const dir = (...p) => path.join(studioRoot, ...p);

  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
  };
  const writeJson = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  };
  const list = (d, test) => {
    try { return fs.readdirSync(d).filter(f => !f.startsWith('.') && (!test || test.test(f))).sort(); }
    catch (_) { return []; }
  };
  const kindOf = name =>
    IMAGE.test(name) ? 'image' : VIDEO.test(name) ? 'video' : LINK.test(name) ? 'link' : 'file';
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen';

  // ── more than one board in a folder ──────────────────────────────────────────
  //
  // Boards beside one `.designbook` folder share the folder, and that is the point of it:
  // the moodboard, the parts, the assets, the tokens and the trash are the repo's, not one
  // board's. Its pages are the exception. They were shared too, so a second board in a
  // folder came up holding every frame of the first and there was no way to keep a web
  // board and a phone board in one repo.
  //
  // So a page belongs to the board whose file names its folder, `pages/<board>/`, as soon
  // as there is more than one board beside the folder. A folder with one board keeps
  // `pages/` flat, which is every board written before this, and the grouping appears by
  // itself the day a second board is added.
  // `boardPath()` rather than the board this server was started with: a server started in
  // a folder before its board file existed finds the board by looking, and it has to group
  // its pages by the board it found.
  const BOOK = /\.(designbook|design)$/i;
  const boardName = () => {
    const file = boardPath() || '';
    const base = path.basename(file);
    // `.designbook` on its own is the folder, not a board called nothing.
    return base.length > '.designbook'.length && BOOK.test(base) ? file : '';
  };
  const boardStem = () => path.basename(boardName()).replace(BOOK, '');
  const boardsBeside = () => {
    const file = boardName();
    if (!file) return [];
    try {
      return fs.readdirSync(path.dirname(file)).filter(f => !f.startsWith('.') && BOOK.test(f));
    } catch (_) { return []; }
  };
  // Asked for on every frame, so the readdir behind it is held for a moment. A folder of
  // boards holds a handful of files, and a board added now shows up a second later.
  let homeSeen = { at: 0, value: '' };
  function pagesHome() {
    const now = Date.now();
    if (!homeSeen.value || now - homeSeen.at > 2000) {
      const stem = boardStem();
      homeSeen = { at: now, value: stem && boardsBeside().length > 1 ? `pages/${stem}` : 'pages' };
    }
    return homeSeen.value;
  }
  const pagesDir = (...p) => dir(...pagesHome().split('/'), ...p);
  const pageRel = file => `${pagesHome()}/${file}`;
  // A poster is a picture of one board's frame, and two boards in a folder can each hold a
  // page called `01-home`. The cache is keyed by the folder the pages are in rather than by
  // the board folder, so neither board draws over the other's pictures.
  const posterRoot = () => (pagesHome() === 'pages' ? studioRoot : pagesDir());

  // What every page on this board looks like besides its own file: the project's tokens and
  // fonts as the kit is handed them, everything in the board folder a page can import or
  // show (parts, components, assets, tokens.css), the kit, and the code that compiles and
  // photographs a page. A picture taken under a different one of these is a picture of a
  // board that is gone, so a poster carries it and is current only while it still matches.
  //
  // The files the board writes about itself (its index, its checks, its rules, the pages
  // whose own times are checked frame by frame) are left out, or every scan would throw
  // every picture away.
  // `assets.json` is a list of the repo's pictures, rewritten by every rescan. It never
  // changes how a page looks, and while it counted here each rescan threw away every
  // picture on the board at once: zoom out, and a wall of frames saying they were drawing.
  // Bumped whenever something the board shows may have changed: the watcher's every event in
  // the board folder or the project, and every route here that writes a page. What is held
  // between polls (the list of frames, the look of every page) is held for one generation.
  let boardGen = 0;
  const boardChanged = () => { boardGen++; };

  const notLook = new Set(['pages', 'refs', 'exports', 'refs.json', 'checks.json', 'studio.json', 'assets.json']);
  const renderCode = ['astro.js', 'render-page.mjs', 'posters.js'];
  const stampFiles = (h, root, skip) => {
    let names = [];
    try { names = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return; }
    for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.') || (skip && skip(e.name))) continue;
      const full = path.join(root, e.name);
      if (e.isDirectory()) { stampFiles(h, full); continue; }
      try { const st = fs.statSync(full); h.update(`${full}\0${Math.round(st.mtimeMs)}\0${st.size}\n`); } catch (_) {}
    }
  };
  // Worked out again when something in the board folder changes (the watcher says so, see
  // `boardChanged`) or the project's tokens do, and otherwise every ten seconds, for the
  // files nothing watches. It was every second, which was a walk of the whole board
  // folder, the kit and the renderer once a second for as long as the board was polled.
  let lookSeen = { at: 0, gen: -1, tokens: null, value: '' };
  function posterLook() {
    const now = Date.now();
    if (lookSeen.value && lookSeen.gen === boardGen && lookSeen.tokens === astro.tokens
      && now - lookSeen.at < 10000) return lookSeen.value;
    const gen = boardGen;
    const tokens = astro.tokens;
    const h = crypto.createHash('sha1');
    h.update(astro.tokens || '');
    stampFiles(h, studioRoot, name => notLook.has(name) || /^CLAUDE.*\.md$/.test(name));
    stampFiles(h, path.join(astro.appDir, 'astro-kit'));
    for (const f of renderCode.map(name => path.join(astro.appDir, 'tools', name))) {
      try { const st = fs.statSync(f); h.update(`${f}\0${Math.round(st.mtimeMs)}\n`); } catch (_) {}
    }
    lookSeen = { at: now, gen, tokens, value: h.digest('hex').slice(0, 16) };
    return lookSeen.value;
  }
  // Whether a picture is of the frame as it is now: the same look, and its own file the
  // one it was taken of. Anything else is not shown and not reported; the frame asks for
  // a new one instead.
  function posterCurrent(meta, changed) {
    if (!meta || meta.look !== posterLook()) return false;
    let now = changed;
    // A live page has no file of its own (`changed` is 0 and `path` is its route, such as
    // `/about`): reading `/about` off the disk failed, every web picture counted as stale,
    // and the board asked for it again on every redraw and showed none of them.
    if (now === undefined && meta.path && meta.changed) {
      try { now = Math.round(fs.statSync(meta.path).mtimeMs); } catch (_) { return false; }
    }
    return !now || meta.changed === now;
  }
  // What Claude is told about this board. One board in a folder keeps `CLAUDE.md`, the
  // name every repo already points at. More than one and each board gets its own file,
  // because both servers write this on every scan and the two boards were taking turns
  // overwriting it with each other's frames.
  const rulesPath = () => dir(pagesHome() === 'pages' ? 'CLAUDE.md' : `CLAUDE-${boardStem()}.md`);

  // The board document and its sections live in their own file: it is the one thing
  // here that is a format rather than a mechanism.
  // The board file, read once for each time it changes rather than once for each time it is
  // asked about. Reading the board for the board's poll asked for it six times (the frames'
  // places, the sections, the arrangement, the HTML question, the name, the project), and
  // the poll comes every few seconds from every window. A stat says whether it changed;
  // what comes back is parsed afresh each time, so nobody holding one can change another's.
  const heldJson = new Map(); // file -> { stamp, text }
  const stampOf = file => {
    try {
      const st = fs.statSync(file, { bigint: true });
      return `${st.mtimeNs}|${st.size}|${st.ino}`;
    } catch (_) { return ''; }
  };
  const readJsonHeld = (file, fallback) => {
    const stamp = stampOf(file);
    if (!stamp) { heldJson.delete(file); return fallback; }
    let had = heldJson.get(file);
    if (!had || had.stamp !== stamp) {
      try { had = { stamp, text: fs.readFileSync(file, 'utf8') }; } catch (_) { return fallback; }
      heldJson.set(file, had);
    }
    try { return JSON.parse(had.text); } catch (_) { return fallback; }
  };
  const writeJsonHeld = (file, value) => { heldJson.delete(file); writeJson(file, value); };
  const { boardPath, readBoard, writeBoard, listSections } =
    createBoard({ studioRoot, boardFile, readJson: readJsonHeld, writeJson: writeJsonHeld, slug });
  const config = readBoard;


  // A canvas can point at a project's own dev server. Everything it serves is then shown
  // live on the board, running its own framework, rather than redrawn here.
  let live = null;
  let servePort = 0;  // what this canvas server ended up listening on
  let history = null; // commits the board's files to the branch you are on (history.js)
  // The board's own Astro: what compiles a page written in components (astro.js). It belongs
  // to the board and not to the project, so it is the same in a native repo as in a web one.
  const astro = new AstroSource({ studioRoot, appDir: path.resolve(fileURLToPath(new URL('..', import.meta.url))), log: line => console.log(line) });
  const readyCache = new Map(); // url -> the last answer, for a few seconds

  // Is this page really being served, rather than an error page about the server?
  //
  // A page that answered once answers again: asking costs a full render on the dev server,
  // and the board asks for every frame it can see. A page that did not is asked again
  // soon, because it is probably still starting up.
  // How many HTML files the project has, outside the board's own folder. Counted once
  // per server, because it is a walk of the repo, and only to know whether to ask.
  let htmlCounted = null;
  function htmlCount() {
    if (htmlCounted !== null) return htmlCounted;
    let n = 0;
    try {
      walkProject(repoRoot, (full, rel, base) => {
        if (/\.html?$/i.test(base) && !full.startsWith(studioRoot + path.sep)) n++;
      });
    } catch (_) {}
    return (htmlCounted = n);
  }

  async function served(url) {
    const seen = readyCache.get(url);
    const age = seen ? Date.now() - seen.at : Infinity;
    if (seen && age < (seen.value.ok ? 600000 : 2000)) return { ...seen.value, cached: true };

    let value;
    try {
      const res = await fetch(url, { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(45000) });
      // The frame is loading the same page at the same time; this one only needs to know
      // whether it answered, so its body is thrown away unread.
      try { await res.body?.cancel(); } catch (_) {}
      value = { ok: res.ok, status: res.status, why: res.ok ? '' : `the page answered ${res.status}` };
    } catch (err) {
      value = { ok: false, status: 0, why: err.name === 'TimeoutError' ? 'still rendering' : 'nothing is answering' };
    }
    readyCache.set(url, { at: Date.now(), value });
    return value;
  }
  function liveConfig() {
    const cfg = config().live;
    if (!cfg || !cfg.command) return null;
    return {
      cwd: path.resolve(studioRoot, cfg.cwd || '..'),
      command: cfg.command,
      routes: Array.isArray(cfg.routes) ? cfg.routes : null,
      frame: cfg.frame || { width: 1440, height: 900 }
    };
  }

  // The project this board is about: where its design system, its components and its
  // fonts are read from.
  //
  // Usually the folder the board file sits in, because a board lives in the repo it draws.
  // A board can also sit outside that repo, which is how one board covers two apps: a
  // phone board beside the iOS folder and the Android one, shared by both. Such a board
  // says where the project is in its own `project` field, a path from the board file.
  //
  // It matters more than it looks. A board with no project under it reads no tokens at
  // all, and every screen on it comes out in the kit's fallback blue while looking
  // entirely deliberate.
  const declaredProject = () => {
    const told = config().project;
    if (!told) return '';
    const at = path.resolve(path.dirname(boardPath() || studioRoot), String(told));
    return fs.existsSync(at) ? at : '';
  };
  const projectRoot = () => {
    const cfg = liveConfig();
    return cfg ? cfg.cwd : (declaredProject() || repoRoot);
  };

  // Walking a project costs a tree walk, and the canvas asks on every view change.
  let projectCache = { at: 0, root: '', value: null };
  // Reading every file in a project is the most expensive thing here, so it is held
  // longer than the rest and thrown away whenever a file changes.
  let paletteCache = { at: 0, root: '', value: null };
  function paletteFor(root) {
    const now = Date.now();
    if (!paletteCache.value || paletteCache.root !== root || now - paletteCache.at > 20000) {
      paletteCache = { at: now, root, value: readPalette(root) };
    }
    return paletteCache.value;
  }

  // What the board's own frames use, as opposed to what the project's code declares.
  //
  // Only `pages` and `parts`: the rest of the studio folder is either generated from this
  // very reading (CLAUDE.md, studio.json) or is somebody's own state, and reading the
  // generated files back would feed the list into itself, a colour printed once becoming
  // a colour "used" forever.
  //
  // Not cached on a timer like the project's palette. The point of it is that a frame
  // drawn a second ago is already in it, and the pages folder is small enough that reading
  // it costs nothing next to the project walk.
  function boardPalette() {
    const merge = (a, b) => {
      const by = new Map();
      for (const entry of [...(a || []), ...(b || [])]) {
        const had = by.get(entry.value);
        if (had) had.count += entry.count;
        else by.set(entry.value, { ...entry });
      }
      return [...by.values()].sort((x, y) => y.count - x.count);
    };
    const out = { colours: [], fonts: [], svgFiles: [], files: 0 };
    for (const where of [pagesDir(), dir('parts')]) {
      let read;
      try { read = readPalette(where); } catch (_) { continue; }
      out.colours = merge(out.colours, read.colours);
      out.fonts = merge(out.fonts, read.fonts);
      out.svgFiles = [...out.svgFiles, ...read.svgFiles];
      out.files += read.files;
    }
    return out;
  }
  // A native project's design system, read from its Swift and Kotlin. A few seconds, because
  // reading is cheap and the file somebody is editing is the one that has to be current.
  let nativeCache = { at: 0, root: '', value: null };
  function nativeFor(root) {
    const now = Date.now();
    if (nativeCache.root !== root || now - nativeCache.at > 3000) {
      let value = null;
      try { value = readNativeTokens(root); } catch (_) {}
      nativeCache = { at: now, root, value };
    }
    return nativeCache.value;
  }
  // What this board does with git (keepmode.cjs): the editor's setting and the board's own
  // choice, whichever is the stricter. Two older settings reach here as `off`.
  const editorMode = () => (process.env.STUDIO_HISTORY === 'off'
    ? keepMode.stricter('off', process.env.STUDIO_GIT)
    : keepMode.stricter(process.env.STUDIO_GIT, process.env.STUDIO_PUSH === 'off' ? 'local' : 'push'));
  const gitMode = () => keepMode.stricter(editorMode(), readBoard().history);
  let hidden = null;

  // A web project's own system, in the kit's names (webtokens.js). `system` in the board
  // file is what somebody chose by hand for a role the reading got wrong.
  let webCache = { at: 0, key: '', value: null };
  function webFor(root) {
    const set = readBoard().system || {};
    const key = root + JSON.stringify(set);
    if (webCache.key !== key || Date.now() - webCache.at > 20000) {
      let value = null;
      try { value = readWebTokens(root, { set }); } catch (_) {}
      webCache = { at: Date.now(), key, value };
    }
    return webCache.value;
  }
  // Which of the two systems this board draws with. A folder can hold a phone app and a
  // website; the board says which it is about (rules.js boardKind), and a project with no
  // Swift or Kotlin to read is a web one.
  function systemFor(root) {
    const native = nativeFor(root);
    const isNative = native && (native.roles || []).length + (native.brand || []).length > 0;
    const web = webFor(root);
    if (web && (!isNative || boardKind({ board: boardPath(), pages: listPages() }) === 'web')) return { kind: 'web', web };
    return native ? { kind: 'native', native } : { kind: '', web: null };
  }
  function systemCss() {
    const root = projectRoot();
    const sys = systemFor(root);
    if (sys.kind === 'web') return [webFontCss(root, sys.web.type.families), webTokenCss(sys.web)].filter(Boolean).join('\n');
    return [tokenCss(sys.native), fontCss(readFontFiles(root))].filter(Boolean).join('\n');
  }
  function project() {
    const root = projectRoot();
    const now = Date.now();
    if (projectCache.value && projectCache.root === root && now - projectCache.at < 5000) {
      return projectCache.value;
    }
    projectCache = { at: now, root, value: readProject(root) };
    return projectCache.value;
  }

  // What the design system is read from.
  //
  // The project's own stylesheets when it declares tokens. When it declares none, the
  // tokens.css the setup pass wrote from what the repo actually uses, so the Design
  // system view reads something true of this repo rather than nothing at all.
  function stylesFor() {
    const found = project().styles;
    if (found.length) return found;
    const own = dir('tokens.css');
    if (!fs.existsSync(own)) return found;
    const rel = path.relative(projectRoot(), own).split(path.sep).join('/');
    if (rel.startsWith('..')) return found;
    const count = readCustomProperties(own).length;
    return count ? [{ file: rel, count }] : found;
  }

  // Setting a repo up.
  //
  // A board is a file, and a repo with no such file has not been set up: the board shows
  // one Setup button, and nothing is written into the repo until it is pressed. That is
  // why everything derived is held back while this is true: looking at a repo must not
  // change it.
  const setupNeeded = () => !fs.existsSync(boardPath());
  let settingUp = false;

  // Whether the project could render a page of ours that imports one of its components.
  // Whatever this answers is the reason a screen was left out, because the alternative to
  // leaving it out is a frame drawing a guess.
  function canCompile(file) {
    const cfg = liveConfig();
    if (!cfg) return 'no dev server in this repo to compile it';
    if (!experimentState(cfg.cwd).enabled) {
      return "the project does not serve the board's pages yet: turn previews on, then run Setup again";
    }
    const ext = path.extname(file);
    const need = ext === '.vue' ? 'vue' : ext === '.svelte' ? 'svelte' : 'react';
    const pkg = readJson(path.join(cfg.cwd, 'package.json'), {}) || {};
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    if (!deps[`@astrojs/${need}`]) return `this project has no @astrojs/${need} to compile ${ext} with`;
    return '';
  }

  // An experiment written as a real page of the project: it can import the project's
  // components and styles, and the project's own dev server compiles it.
  // A page written in components, compiled by the board's own Astro and served from the
  // board's own address. Its id keeps the `exp:` it has always had, so a board written before
  // this still points at the same frames.
  function astroPages() {
    return list(pagesDir(), /\.astro$/).map(file => {
      const id = file.replace(/\.astro$/, '');
      const meta = astroPageMeta(pagesDir(file));
      return {
        id: 'exp:' + id,
        kind: 'astro',
        source: 'canvas',
        file: pageRel(file),
        sourceFile: pageRel(file),
        url: astro.urlFor(pageRel(file)),
        title: meta.title || id.replace(/[-_]/g, ' '),
        frame: { width: Number(meta.width) || 393, height: Number(meta.height) || 852 },
        // How much of that frame is the device, so a frame can be shown without it.
        band: Number(meta.band) || 0,
        // The screen inside the device, in points.
        screen: { width: Number(meta.screenW) || 0, height: Number(meta.screenH) || 0 },
        // Longer than the glass, so it scrolls inside the device rather than growing the
        // frame. The board hands such a frame its own wheel.
        rolls: meta.rolls === 'yes',
        // A screen grows with what is in it unless it was made at a size somebody chose.
        sized: !!meta.height && meta.grow !== 'yes',
        group: meta.group || '',
        sources: meta.source ? meta.source.split(',').map(f => f.trim()).filter(Boolean) : []
      };
    });
  }

  function livePages() {
    const cfg = liveConfig();
    if (!cfg || !live || !live.url) return [];
    const routes = live.routes || cfg.routes || discoverRoutes(cfg.cwd);
    // The live folder sits outside the board, so a source path is given relative to
    // the board folder: that is what the extension resolves when opening a file.
    const toCanvas = rel => path.relative(studioRoot, path.join(cfg.cwd, rel)).split(path.sep).join('/');
    return routes.map(route => {
      const bare = route === '/' ? '/' : route.replace(/\/$/, '');
      const rel = routeSource(cfg.cwd, bare);
      return {
        id: 'live:' + route,
        kind: 'live',
        source: 'live',
        file: route,
        sourceFile: rel ? toCanvas(rel) : '',
        url: live.url + route,
        title: routeTitle(bare),
        frame: cfg.frame,
        group: 'Live'
      };
    });
  }

  // Every frame on the board, held between asks.
  //
  // Working it out stats every page and every file each page was built from, reads the head
  // of every page and the board file, and it was done afresh for every question: the
  // board's poll, every picture a frame asked for, every check. It is held now for as long
  // as nothing has changed, which the watcher says (`boardChanged`), and the board file's
  // own stamp says for that file. A second and a half at most even so, because a page built
  // from a project file nobody watches still has to notice that file changing.
  let pagesHeld = { at: 0, key: '', value: null };
  function listPages() {
    const key = `${boardGen}|${stampOf(boardPath())}|${pagesHome()}|${live && live.url}|${live && live.routes ? live.routes.join(' ') : ''}`;
    const now = Date.now();
    if (!pagesHeld.value || pagesHeld.key !== key || now - pagesHeld.at > 1500) {
      pagesHeld = { at: now, key, value: readPages() };
    }
    // A copy of the list, so a caller sorting or filtering it in place cannot change what
    // the next caller is handed.
    return pagesHeld.value.slice();
  }

  // One name for a frame, from whatever somebody has in hand.
  //
  // `/__api/studio` hands out a frame's id, its file and its title, and an agent reaching
  // for a frame reaches for whichever it read last: `{"page":"pages/01-life.astro"}` was
  // answered "no such frame" three times by routes that only knew the id. So every route
  // that takes a frame takes any of them: the id, the file as `/__api/studio` gives it, the
  // file as the repo has it, the bare file name with or without its extension, the
  // absolute path, or the title.
  function findFrame(want, pages = listPages()) {
    const asked = String(want === undefined || want === null ? '' : want).trim();
    if (!asked) return null;
    const lower = asked.toLowerCase();
    const full = path.isAbsolute(asked) ? path.resolve(asked) : '';
    const base = p => (p.file ? path.basename(p.file) : '');
    const tests = [
      p => p.id === asked,
      p => p.file === asked || p.sourceFile === asked,
      p => !!full && p.path === full,
      p => p.id === 'exp:' + asked || p.id === 'canvas:' + asked || p.id === 'live:' + asked,
      p => base(p) === asked,
      p => p.source === 'canvas' && base(p).replace(/\.[^.]+$/, '') === asked,
      p => p.title === asked,
      p => String(p.title || '').toLowerCase() === lower,
      // The number a file is given is not part of what somebody called it.
      p => String(p.title || '').toLowerCase().replace(/^\d+[\s.-]+/, '') === lower
    ];
    for (const test of tests) {
      const hit = pages.find(test);
      if (hit) return hit;
    }
    // The file as it is named from the repo, `.designbook/pages/01-life.astro`.
    const inBoard = asked.replace(/^\.\//, '');
    const folder = path.basename(studioRoot) + '/';
    if (inBoard.startsWith(folder)) return findFrame(inBoard.slice(folder.length), pages);
    return null;
  }
  const noFrame = want =>
    `no such frame: "${String(want || '')}". A frame is named by its id (exp:01-home), its file ` +
    'as /__api/studio gives it (pages/01-home.astro), the file name (01-home.astro or 01-home), or its title';

  // A screen is either a JSON file that the visual editor owns, or a plain .html file
  // that the repo already had. Both belong on the same board: a repo that has been
  // mocking screens in HTML should not have to convert anything to be seen.
  function readPages() {
    const out = [];
    for (const file of list(pagesDir(), /\.json$/)) {
      const doc = readJson(pagesDir(file), {});
      const id = file.replace(/\.json$/, '');
      out.push({
        id,
        kind: 'puck',
        source: 'canvas',
        file: pageRel(file),
        title: doc.title || id,
        frame: doc.frame || { width: 390, height: 844 },
        group: doc.group || '',
        x: typeof doc.x === 'number' ? doc.x : null,
        y: typeof doc.y === 'number' ? doc.y : null
      });
    }
    for (const file of list(pagesDir(), /\.html$/)) {
      const id = file.replace(/\.html$/, '');
      const meta = htmlMeta(pagesDir(file));
      if (meta.stub) continue;
      out.push({
        id: 'canvas:' + file,
        kind: 'html',
        source: 'canvas',
        file: pageRel(file),
        url: `/@studio/${pageRel(file).split('/').map(encodeURIComponent).join('/')}`,
        title: meta.title || id.replace(/[-_]/g, ' '),
        frame: { width: Number(meta.width) || 390, height: Number(meta.height) || 844 },
        // A frame made at a chosen size keeps it, and what does not fit is cropped:
        // measuring would quietly turn an Instagram square into whatever its content
        // came to. A screen is the exception, because a screen scrolls.
        sized: !!meta.height && meta.grow !== 'yes',
        group: meta.group || '',
        sources: meta.source ? meta.source.split(',').map(f => f.trim()).filter(Boolean) : [],
        x: null,
        y: null
      });
    }
    out.push(...livePages());
    out.push(...astroPages());

    // The absolute path of whatever a frame is: copied, it has to work in a terminal, in
    // another editor, in a message to somebody else.
    for (const page of out) {
      const rel = page.sourceFile || page.file;
      if (!rel) continue;
      page.path = path.resolve(studioRoot, rel);
      // When the file behind this frame last changed. A frame that measures itself does
      // it when its own page changed, not whenever anything on the board did: a board
      // where every tall frame re-measures on a timer is a board that shuffles under you.
      try { page.changed = Math.round(fs.statSync(page.path).mtimeMs); } catch (_) {}

      // A page built from code says which code (`designbook-source`), and when any of that
      // code is newer than the page the page is out of date, whatever it looks like. A copy
      // of a screen drifts from the screen the week somebody changes the screen.
      if (page.sources && page.sources.length && page.changed) {
        const root = projectRoot();
        const newer = [];
        for (const rel of page.sources) {
          try {
            const at = fs.statSync(path.resolve(root, rel)).mtimeMs;
            if (at > page.changed + 1000) newer.push(rel);
          } catch (_) {}
        }
        if (newer.length) page.stale = newer;
      }
    }

    const positions = readBoard().frames;
    for (const page of out) {
      const saved = positions[page.id];
      if (!saved) continue;
      if (typeof saved.x === 'number') { page.x = saved.x; page.y = saved.y; }
      // A frame with a device round it is the size of the device, and nothing else.
      //
      // A size saved for one is always from before: either the screen's own size, from a
      // board written before the device was drawn, or an earlier device's. Honour it and
      // the frame is smaller than the page, so the band and everything on the right of it
      // is cut off, which is what Karan was looking at. There is also nothing to honour:
      // a photograph of a phone cannot be some other width and still have the page fit the
      // hole in it, so the width is not a choice anybody makes. The height is the device's
      // too, because a page longer than the screen scrolls behind the glass rather than
      // making the phone taller. A frame with no device keeps whatever was saved for it.
      if (!page.band && (typeof saved.width === 'number' || typeof saved.height === 'number')) {
        page.frame = {
          width: saved.width || page.frame.width,
          height: saved.height || page.frame.height
        };
        // A height that was chosen by hand is never measured again.
        if (typeof saved.height === 'number') page.sized = true;
      }
      // Unless it is set to fit what is in it, and then the height on the board is the
      // last measurement rather than a decision, and it is taken again.
      if (saved.fit) { page.fit = true; page.sized = false; }
      // A frame shown on another device than the one its page was written for.
      //
      // The page is asked for on that device and the frame takes that device's size, so
      // a website on an iPhone really is the website at a phone's viewport rather than a
      // wide page squeezed into a narrow box. Nothing in the page is edited: this is the
      // same kind of switch as the bezel, kept in the board file beside it.
      if (saved.device && SHOT_SIZES[saved.device]) {
        const want = SHOT_SIZES[saved.device];
        page.device = saved.device;
        page.frame = { width: want.frame[0], height: want.frame[1] };
        page.band = want.band;
        page.url = page.url + (page.url.includes('?') ? '&' : '?') + 'device=' + saved.device;
        if (saved.device === 'none') { page.bezel = false; page.band = 0; }
        continue;
      }
      // The device drawn round a frame is part of the frame, so turning it off makes the
      // frame smaller by the band on each side and asks for the page without it.
      if (saved.bezel === false && page.band) {
        page.bezel = false;
        page.frame = {
          width: page.frame.width - page.band * 2,
          height: page.frame.height - page.band * 2
        };
        page.url = page.url + (page.url.includes('?') ? '&' : '?') + 'bezel=0';
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  // What each device comes to on the board: the whole photograph, and how much of it is
  // band on the left. Worked out from `devices.json`, the same file `Screen.astro` reads,
  // so the frame the board lays out can never be a different size from what was drawn.
  const SHOT_SIZES = (() => {
    let shots = {};
    try {
      shots = JSON.parse(fs.readFileSync(
        path.join(appRoot, 'astro-kit', 'devices', 'devices.json'), 'utf8'));
    } catch (_) { return {}; }
    const out = { none: { frame: [1440, 900], band: 0 } };
    for (const [name, d] of Object.entries(shots)) {
      if (!d || !d.size || !d.image || !d.screen) continue;
      const scale = d.size[0] / d.screen[2];
      out[name] = {
        frame: [Math.round(d.image[0] * scale), Math.round(d.image[1] * scale)],
        band: Math.round(d.screen[0] * scale)
      };
    }
    out.android = { frame: [382, 822], band: 11 };
    return out;
  })();

  function htmlMeta(file) {
    let head = '';
    try {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, 4096, 0);
      fs.closeSync(fd);
      head = buf.subarray(0, n).toString('utf8');
    } catch (_) { return {}; }
    const meta = {};
    const re = /<meta\s+name=["'](?:designbook|design|canvas)-([a-z]+)["']\s+content=["']([^"']*)["']/gi;
    let m;
    while ((m = re.exec(head))) meta[m[1].toLowerCase()] = m[2];
    const title = head.match(/<title>([^<]*)<\/title>/i);
    if (title && !meta.title) meta.title = title[1].trim();
    meta.stub = isStub(file, head);
    return meta;
  }

  // An unfilled convert stub.
  //
  // The convert pass writes one small file per component it found, each an empty
  // `<div id="root">` waiting to be drawn into. Nobody asked for them as frames, and a
  // board that lists them puts eighty blank 1440 by 900 rectangles between the real
  // screens: at any zoom where you can see the board, those white sheets are most of it.
  // A stub is not a page until something is drawn in it, so it is not listed until then.
  function isStub(file, head) {
    if (!/design-from:/.test(head)) return false;
    let text = head;
    if (!/<\/body>/i.test(head)) {
      try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return false; }
    }
    const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(text);
    if (!body) return false;
    const left = body[1]
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<div\s+id=["']root["']\s*>\s*<\/div>/i, '')
      .trim();
    return left === '';
  }

  function listRefs() {
    const meta = readJson(dir('refs.json'), { items: {} });
    return list(dir('refs')).map(name => {
      const item = (meta.items && meta.items[name]) || {};
      return {
        name,
        kind: kindOf(name),
        url: `/@studio/refs/${encodeURIComponent(name)}`,
        note: item.note || '',
        // What kind of decision this reference carries, picked when it was added.
        tags: Array.isArray(item.tags) ? item.tags : [],
        x: typeof item.x === 'number' ? item.x : null,
        y: typeof item.y === 'number' ? item.y : null,
        width: typeof item.width === 'number' ? item.width : 320
      };
    });
  }

  // A frame with nothing in it yet, at exactly the size that was asked for.
  //
  // In a project the canvas can compile experiments for, it is a page of that project,
  // so it can import the project's own layouts and components and is the real thing from
  // the first minute. Only where that is not possible is it a plain HTML file.
  // Which frames somebody is working on right now.
  //
  // An agent runs in a terminal and cannot call into the editor, but it can write a
  // file. One frame id per line in `.designbook/.working` and the board shows that frame as
  // being worked on; remove the line, or the file, and the board loads what was made.
  //
  // An agent that dies leaves its lines behind, and the frames it named said "Being
  // designed" for ever, with nothing on the board to say why. So the file counts for a
  // quarter of an hour after it was last written: an agent still at work writes it again,
  // and one that has gone stops being believed. `/__api/studio` says how old the file is
  // and which frames an expired one still names, so the board can offer to clear it;
  // `PUT /__api/working` with no ids does.
  //
  // A line may name its frame any way `findFrame` understands, and is handed on as the
  // frame's id, which is what the board matches on.
  const WORKING_FOR = 15 * 60 * 1000;
  let workingWarned = 0;
  function workingState() {
    let st;
    try { st = fs.statSync(dir('.working')); } catch (_) { return { ids: [], since: 0, expired: false, left: [] }; }
    let lines = [];
    try {
      lines = fs.readFileSync(dir('.working'), 'utf8')
        .split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));
    } catch (_) {}
    const pages = lines.length ? listPages() : [];
    const ids = lines.map(l => (findFrame(l, pages) || { id: l }).id);
    const since = Math.round(st.mtimeMs);
    const expired = Date.now() - st.mtimeMs > WORKING_FOR;
    if (expired && ids.length && workingWarned !== since) {
      workingWarned = since;
      console.log(`[design book] .designbook/.working was last written ${Math.round((Date.now() - st.mtimeMs) / 60000)} minutes ago; ` +
        `not showing ${ids.join(', ')} as being designed any more. PUT /__api/working with no ids clears it.`);
    }
    return { ids: expired ? [] : ids, since, expired, left: expired ? ids : [] };
  }
  function working() { return workingState().ids; }

  // Checking a frame, and what came of it.
  //
  // The agent asks by writing frame ids into `.designbook/.check`, one per line, because it
  // runs in a terminal and cannot call in. The canvas does the looking: it draws the
  // page and measures what is on it. While a frame is being looked at the board shows it
  // being scanned; what is found is kept in `.designbook/checks.json` and shown on the frame.
  const checking = new Set();

  function asked() {
    try {
      return fs.readFileSync(dir('.check'), 'utf8')
        .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    } catch (_) { return []; }
  }

  const readChecks = () => readJsonHeld(dir('checks.json'), {}) || {};

  // Where an exported frame lands: the Desktop, where a file you are about to use goes,
  // rather than inside the repo where it would have to be found and then moved.
  function exportsDir() {
    const desktop = path.join(os.homedir(), 'Desktop');
    try { fs.accessSync(desktop, fs.constants.W_OK); return desktop; } catch (_) {}
    return dir('exports');
  }

  async function runCheck(id) {
    const page = listPages().find(p => p.id === id);
    if (!page || !page.url) return;
    const url = page.url.startsWith('http') ? page.url : `http://localhost:${servePort}${page.url}`;
    let issues = [];
    let failed = '';
    // The check has its own end inside the browser (check.js), and this is the end of the
    // whole of it, the wait for a free page included: whatever happens, the frame is told
    // something within the limit and the next check starts.
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(CHECK_LIMIT / 1000)} s`)), CHECK_LIMIT + 2000);
    });
    try {
      issues = await Promise.race([late, check({
        url,
        width: page.frame.width,
        height: page.frame.height,
        grow: !page.sized,
        // A screen scrolls, so only what is wider than it is a fault. One whose height was
        // chosen from the phone and desktop sizes is still a screen: choosing the size
        // does not turn it into a poster.
        screen: !page.sized || isScreenSize(page.frame.width, page.frame.height),
        // Tap targets are a screen's problem. A poster has no taps in it.
        touch: (!page.sized || isScreenSize(page.frame.width, page.frame.height)) && page.frame.width <= 500,
        system: page.kind === 'live' ? null : {
          allowed: [...paletteFor(projectRoot()).colours.map(c => c.value), ...nativeHexes(nativeFor(projectRoot()))],
          targets: targetsFor(readBoard(), (listSections(listPages()).find(b => b.frames.includes(id)) || {}).id)
        },
        limit: CHECK_LIMIT
      })]);
    } catch (err) {
      failed = err.message;
    } finally {
      clearTimeout(timer);
    }
    const all = readChecks();
    all[id] = { at: new Date().toISOString(), title: page.title, issues, failed };
    writeJson(dir('checks.json'), all);
    return all[id];
  }

  // Two at a time, each with an end. They were one long chain of promises, so a check that
  // never finished held every check asked for after it, and every one of those frames said
  // it was being analysed for as long as the board was open. Each one now ends within its
  // limit (runCheck), and two run side by side, because they borrow pages from the one
  // browser that is already open rather than each starting their own.
  const CHECK_LANES = 2;
  const checkWaiting = [];          // { id, resolve }, oldest first
  const checkPromises = new Map();  // frame id -> when its check is done
  let checksRunning = 0;
  function pumpChecks() {
    while (checksRunning < CHECK_LANES && checkWaiting.length) {
      const job = checkWaiting.shift();
      checksRunning++;
      Promise.resolve()
        .then(() => runCheck(job.id))
        .catch(() => {})
        .finally(() => {
          checking.delete(job.id);
          checkPromises.delete(job.id);
          checksRunning--;
          job.resolve();
          pumpChecks();
        });
    }
  }
  // Answers when every frame asked for has been looked at. A frame can be named any way
  // `findFrame` takes; a name that is no frame is passed over.
  function queueCheck(ids) {
    const pages = listPages();
    const jobs = [];
    for (const raw of ids) {
      const found = findFrame(raw, pages);
      if (!found) continue;
      const id = found.id;
      if (checkPromises.has(id)) { jobs.push(checkPromises.get(id)); continue; }
      checking.add(id);          // shown as scanning from the moment it is asked for
      const done = new Promise(resolve => checkWaiting.push({ id, resolve }));
      checkPromises.set(id, done);
      jobs.push(done);
    }
    pumpChecks();
    return Promise.all(jobs);
  }

  // The pieces the board has made for itself.
  //
  // A badge, a stat block, a quote card: written once for one frame and then wanted
  // again in the next one. They live in `.designbook/parts/` and a page on the board
  // imports them, so the second post is a page of imports rather than a page of new
  // code. Listed here so whoever writes the next one can see what already exists
  // without opening anything.
  function listParts() {
    return list(dir('parts'), /\.(astro|html|jsx)$/).map(name => {
      let note = '';
      try {
        const head = fs.readFileSync(dir('parts', name), 'utf8').slice(0, 600);
        const m = /^\s*(?:\/\/|<!--|\*)\s*(.+)$/m.exec(head.replace(/^---[\s\S]*?\n/, ''));
        if (m) note = m[1].replace(/-->\s*$/, '').trim().slice(0, 120);
      } catch (_) {}
      return { name, file: `parts/${name}`, note };
    });
  }

  // Checked by itself, a moment after it stops changing.
  //
  // A design is finished in a dozen saves, not one, so this waits for the typing to
  // stop. Only the frame whose own file changed is looked at, and only once that file
  // has been still for a few seconds: a check draws the page, which is not free.
  const pending = new Map();   // frame id -> timer
  const SETTLE = 4000;

  function checkSoon(id) {
    clearTimeout(pending.get(id));
    pending.set(id, setTimeout(() => {
      pending.delete(id);
      queueCheck([id]);
    }, SETTLE));
  }

  // Which frames a changed file is behind.
  function framesFrom(file) {
    const rel = path.relative(studioRoot, file).split(path.sep).join('/');
    const inProjectFile = path.relative(projectRoot(), file).split(path.sep).join('/');
    return listPages()
      .filter(p => p.file === rel || p.sourceFile === rel || p.sourceFile === inProjectFile)
      .map(p => p.id);
  }

  // The next number for a frame made here, two digits, counting from what is already
  // in the folder.
  function nextSerial() {
    let top = 0;
    for (const f of list(pagesDir(), /\.(astro|html)$/)) {
      const m = /^(\d+)-/.exec(f);
      if (m) top = Math.max(top, Number(m[1]));
    }
    return String(top + 1).padStart(2, '0');
  }

  // What a frame on the board is called, changed in the file it comes from, with the
  // file renamed to match and every mention of it on the board moved across.
  function renameFrame(id, title) {
    const page = listPages().find(p => p.id === id);
    if (!page) return { error: 'no such frame' };
    if (page.source !== 'canvas') return { error: 'this frame is a page of the project; rename it there' };

    let clean = String(title || '').trim();
    if (!clean) return { error: 'a name is needed' };

    const was = path.basename(page.file);
    const ext = path.extname(was).slice(1);
    const serial = (/^(\d+)-/.exec(was) || [])[1] || nextSerial();
    // The number orders the files and stays on the file, whether or not it was typed
    // back in. It is not put into the name shown: the frames on these boards are called
    // "Above goal", not "12 Above goal", and renaming one should not add a number to it.
    const bare = clean.replace(/^\d+[\s.-]+/, '');
    clean = bare;
    let next = `${serial}-${slug(bare)}.${ext}`;
    let n = 2;
    while (next !== was && fs.existsSync(pagesDir(next))) {
      next = `${serial}-${slug(bare)}-${n++}.${ext}`;
    }

    let text = '';
    try { text = fs.readFileSync(pagesDir(was), 'utf8'); } catch (_) { return { error: 'cannot read it' }; }
    // Where the name really is. An Astro page's name is the `title` on its `<Screen>`
    // tag, which is what the board reads back; it used to be looked for in a
    // `// design: title=` header that these pages have not had for a long time, so a
    // rename moved the file and left the name on the board exactly as it was.
    if (ext === 'astro') {
      const safe = clean.replace(/"/g, "'");
      const tag = /<Screen\b[^>]*>/.exec(text);
      if (tag && /\btitle=/.test(tag[0])) {
        text = text.replace(tag[0], tag[0].replace(
          /\btitle=(?:"[^"]*"|'[^']*'|\{\s*['"][^'"]*['"]\s*\})/,
          `title="${safe}"`
        ));
      } else if (tag) {
        text = text.replace(tag[0], tag[0].replace(/^<Screen\b/, `<Screen title="${safe}"`));
      }
    } else {
      text = text.replace(/<title>[^<]*<\/title>/i, `<title>${clean.replace(/</g, '&lt;')}</title>`);
    }
    fs.writeFileSync(pagesDir(was), text);
    if (next !== was) {
      fs.renameSync(pagesDir(was), pagesDir(next));
      // The old name is gone because the board renamed it: that is a deliberate removal.
      if (history) history.touched();
    }

    const newId = ext === 'astro' ? 'exp:' + next.replace(/\.astro$/, '') : 'canvas:' + next;
    if (newId !== id) {
      const doc = readBoard();
      doc.sections = (doc.sections || []).map(b => ({
        ...b,
        frames: (b.frames || []).map(f => (f === id ? newId : f))
      }));
      if (doc.frames[id]) {
        doc.frames[newId] = doc.frames[id];
        delete doc.frames[id];
      }
      writeBoard(doc);
    }
    return { ok: true, id: newId, file: pageRel(next), title: clean };
  }

  // A page written into the board folder and given its place on the board.
  function placeFrame({ title, section, after, source }) {
    // Numbered, so the frames you made read in the order you made them and can be spoken
    // about: "the third one". The number stays with the frame when it is renamed.
    const serial = nextSerial();
    const named = `${serial} ${title}`;
    const id = `${serial}-${slug(title)}`;
    let file = `${id}.astro`;
    let n = 2;
    while (fs.existsSync(pagesDir(file))) file = `${id}-${n++}.astro`;
    fs.mkdirSync(pagesDir(), { recursive: true });
    fs.writeFileSync(pagesDir(file), source(named));
    boardChanged();

    // Where a new frame lands.
    //
    // Next to the frame you were looking at when you made it, because that is what you are
    // comparing it with. Nothing selected, and it goes last on the board, where new work
    // goes. Never among the pages at the front, which is where the automatic placement
    // would otherwise put it.
    const frameId = 'exp:' + file.replace(/\.astro$/, '');
    const doc = readBoard();
    const bands = listSections(listPages())
      .map(({ id: bandId, name, frames }) => ({ id: bandId, name, frames: frames.filter(f => f !== frameId) }));
    const beside = after ? bands.find(b => b.frames.includes(after)) : null;
    if (beside) beside.frames.splice(beside.frames.indexOf(after) + 1, 0, frameId);
    else {
      // By its id or by the name somebody reads on the board.
      const into = bands.find(b => b.id === section) || bands.find(b => section && b.name.toLowerCase() === String(section).toLowerCase()) || bands[bands.length - 1];
      if (into) into.frames.push(frameId);
    }
    doc.sections = bands;
    writeBoard(doc);
    return { id: frameId, file: pageRel(file) };
  }

  // What a new frame starts as.
  //
  // A screen and nothing else. Everything around it, the status bar, the navigation bar, the
  // tab bar, comes from the kit, which is why this is a dozen lines and not two hundred: that
  // chrome used to be copied into every page, and a change to any of it was a change to every
  // page, each one drifting a little from the last.
  const blankAstro = (title, width, height, grow) => {
    const safe = String(title).replace(/"/g, "'");
    return `---
import Screen from '@kit/base/Screen.astro';
import Stack from '@kit/base/Stack.astro';
import Text from '@kit/base/Text.astro';
import IOSStatusBar from '@kit/ios/IOSStatusBar.astro';
import IOSNavBar from '@kit/ios/IOSNavBar.astro';
---

<Screen title="${safe}" width={${width}} height={${height}}${grow ? ' grow' : ''}>
  <IOSStatusBar />
  <IOSNavBar title="${safe}" />
  <Stack padding="var(--db-screen-x, 24px)" gap={12}>
    <Text size={17} color="var(--db-text-muted, #94A6BA)">${width} x ${height}. Build the screen here.</Text>
  </Stack>
</Screen>
`;
  };

  // Whether this project can see the board folder at all.
  //
  // A canvas that lives somewhere else is linked into the project as `.designbook`, and a
  // bundler resolves a link to where it points, which puts those pages outside the
  // project: their imports fail, nothing in them is watched, and every experiment frame
  // shows the project's error page. One line of config fixes it, and it is the project's
  // line to add, so this says so rather than editing it.
  function checkLink(warn) {
    const cfg = liveConfig();
    if (!cfg) return;
    const link = path.join(cfg.cwd, path.basename(studioRoot));
    let linked = false;
    try { linked = fs.lstatSync(link).isSymbolicLink(); } catch (_) { return; }
    if (!linked) return;

    const config = ['astro.config.mjs', 'astro.config.ts', 'astro.config.js', 'vite.config.js', 'vite.config.ts']
      .map(f => path.join(cfg.cwd, f))
      .find(f => fs.existsSync(f));
    if (!config) return;
    let text = '';
    try { text = fs.readFileSync(config, 'utf8'); } catch (_) { return; }
    if (text.includes('preserveSymlinks')) return;

    warn(
      `[design book] ${path.basename(config)} needs one line, or every experiment will show this ` +
      'project\'s error page:\n' +
      '    vite: { resolve: { preserveSymlinks: true } }\n' +
      `  ${path.basename(studioRoot)} in this project is a link to ${studioRoot}, and without ` +
      'that line the pages in it are resolved outside the project, where their imports do not exist.'
    );
  }

  const emptyPage = title => ({
    title,
    frame: { width: 390, height: 844 },
    group: '',
    data: {
      root: { props: { title } },
      content: [
        { type: 'NavBar', props: { id: 'nav-1', title, leading: 'close' } },
        {
          type: 'ScreenBody',
          props: {
            id: 'body-1',
            children: [
              { type: 'TitleBlock', props: { id: 'title-1', title, subtitle: 'What this screen is for, in one line.' } },
              { type: 'CardRows', props: { id: 'rows-1', context: 'system', rows: 'First | A caption | 12\nSecond |  | 4' } }
            ]
          }
        },
        { type: 'BottomPanel', props: { id: 'cta-1', label: 'Continue', variant: 'primary', disabled: false } }
      ]
    }
  });

  // What goes to Claude in one paste. It names the real files in the open repo, so there
  // is nothing to translate afterwards.
  function briefBody() {
    const found = project();
    const root = projectRoot();
    const styles = found.styles;
    const tokens = styles[0] ? groupTokens(readCustomProperties(path.join(root, styles[0].file))) : null;
    const pages = listPages();
    return rulesBody({
      palette: paletteFor(root),
      native: nativeFor(root),
      web: webFor(root), doc: readBoard(),
      projectRoot: root,
      board: boardPath(),
      live: live && live.url ? { url: live.url, command: liveConfig().command } : null,
      pages,
      sections: listSections(pages),
      refs: listRefs(),
      parts: listParts(),
      components: found.components,
      styles,
      tokens,
      preview: previewState(root)
    });
  }

  function brief(pageId) {
    const L = [];
    L.push('# The canvas');
    L.push('');
    if (pageId) {
      L.push(`Working on: \`${pageId}\`.`);
      L.push('');
    }
    L.push(briefBody());
    L.push('');
    L.push(`The same text is in \`.designbook/${path.basename(rulesPath())}\`, rewritten whenever the project changes.`);
    return L.join('\n');
  }

  return {
    name: 'studio',

    // The repo supplies its own catalog if it has one; otherwise the kit shipped with the
    // extension is used. A virtual module is the only way to decide that at resolve time
    // without the missing file breaking the build.
    resolveId(id) {
      if (id === VIRTUAL_CATALOG) return RESOLVED_CATALOG;
      return null;
    },

    // The catalog is assembled here rather than written by hand.
    //
    // The kit ships a set of components, and every .jsx in .designbook/components is added
    // to it automatically: drop a file in and it appears in the palette, in the gallery
    // and in studio.json, with nothing to register. A local component that takes the
    // name of a kit one replaces it, so a repo can override a button without forking
    // the kit.
    load(id) {
      if (id !== RESOLVED_CATALOG) return null;

      const kitPath = path.join(appRoot, 'kit', 'catalog.jsx');
      const derivePath = path.join(appRoot, 'kit', 'derive.js');
      const localDir = dir('components');
      // A file starting with _ is a helper that components share, not a component.
      const local = list(localDir, /\.jsx$/).filter(f => !f.startsWith('_'));

      const imports = local.map((file, i) => `import * as local${i} from ${JSON.stringify(path.join(localDir, file))};`);
      const entries = local.map((file, i) => `normalise(local${i}, ${JSON.stringify('components/' + file)})`);

      return [
        `import KIT from ${JSON.stringify(kitPath)};`,
        `import { buildPuckConfig, buildIndex, normalise } from ${JSON.stringify(derivePath)};`,
        ...imports,
        '',
        `const local = [${entries.join(', ')}].filter(Boolean);`,
        'const taken = new Set(local.map(c => c.name));',
        'export const CATALOG = [...KIT.filter(c => !taken.has(c.name)), ...local];',
        'export const byName = Object.fromEntries(CATALOG.map(c => [c.name, c]));',
        'export const puckConfig = buildPuckConfig(CATALOG);',
        'export const index = buildIndex(CATALOG);',
        ''
      ].join('\n');
    },

    // The repo's own tokens.css and components.css, when it has them, load after the
    // kit's so they override rather than replace. A repo with neither just uses the kit.
    transformIndexHtml() {
      const tags = [];
      for (const name of ['tokens.css', 'components.css']) {
        if (fs.existsSync(dir(name))) {
          tags.push({ tag: 'link', attrs: { rel: 'stylesheet', href: `/@studio/${name}` }, injectTo: 'head' });
        }
      }
      return tags;
    },

    configureServer(server) {
      // Everything derived, rebuilt together and announced once.
      //
      // Any session in the workspace can change a file: another window, a Claude run, a
      // teammate's pull. The board is told over the dev server's own socket, so whatever
      // changed is on screen without anybody refreshing anything.
      let refreshing = null;
      let rescan = false;
      // The last thing this server wrote into the board file when it saved a frame's
      // size. The board file is watched, so a save comes straight back as "something
      // changed", and something changed is a reason to measure a frame that fits its
      // content: one frame would measure itself for ever and the whole board would
      // shuffle every time it landed. A size the board itself just saved is already on
      // screen, so hearing it back says nothing.
      let ownSave = '';
      const textOf = file => { try { return fs.readFileSync(file, 'utf8'); } catch (_) { return ''; } };
      // `source` means a file of the project itself changed, rather than something in
      // the board folder. Only then is it worth walking the project again, re-reading
      // every colour it uses, or asking the dev server which routes it serves: those are
      // the expensive parts, and the board's own files cannot change any of them.
      // Whatever goes wrong in here, the board is still told: a rescan that threw used to
      // end before the message, and every window went on showing the board from before.
      const refresh = (reason, source) => {
        rescan = rescan || !!source;
        clearTimeout(refreshing);
        refreshing = setTimeout(async () => {
          const walk = rescan;
          rescan = false;
          try {
            if (walk) {
              projectCache.value = null;
              paletteCache.value = null;
              webCache.key = '';
              readyCache.clear();
              const cfg = liveConfig();
              if (cfg && live && live.url) {
                const wanted = cfg.routes || discoverRoutes(cfg.cwd);
                live.routes = await routesWithin(live.url, wanted);
                boardChanged();
              }
            }
            await writeIndex();
            writeRulesFile();
            freshenTokens();
          } catch (err) {
            server.config.logger.warn('[design book] could not read the board again: ' + err.message);
          } finally {
            server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason } });
          }
        }, 300);
      };

      // Which spelling of each route the project serves, asked of its dev server, within a
      // time. A dev server that takes every request and answers none of them kept the board
      // at "routing" for good, an empty board saying it was starting the project. Past the
      // limit the routes are taken as written, which is what happens to any one route that
      // does not answer, and the frames show what the server does with them.
      const ROUTING_LIMIT = 30000;
      const routesWithin = async (url, wanted) => {
        let timer;
        try {
          return await Promise.race([
            // The spellings this board already holds, from its own file, so a folder with
            // two boards keeps each board's own rather than whichever file live.js finds.
            resolveRoutes(url, wanted, { boardFile: boardPath(), known: boardRoutes(readBoard()) }),
            new Promise(resolve => {
              timer = setTimeout(() => {
                server.config.logger.warn(`[live] the dev server did not answer for its routes in ${ROUTING_LIMIT / 1000} s; using them as written`);
                resolve(wanted);
              }, ROUTING_LIMIT);
            })
          ]);
        } catch (err) {
          server.config.logger.warn('[live] could not ask the dev server for its routes: ' + err.message);
          return wanted;
        } finally {
          clearTimeout(timer);
        }
      };

      // The rules file says what the canvas is showing, so it is written from the same
      // data the board uses and never by hand.
      const writeRulesFile = () => {
        if (setupNeeded()) return;
        try {
          const found = project();
          const root = projectRoot();
          const styles = stylesFor();
          const tokens = styles[0]
            ? groupTokens(readCustomProperties(path.join(root, styles[0].file)))
            : null;
          const pages = listPages();
          writeRules(rulesPath(), rulesBody({
            palette: paletteFor(root),
            boardUses: boardPalette(),
            native: nativeFor(root),
            web: webFor(root), doc: readBoard(),
            projectRoot: root,
            board: boardPath(),
            live: live && live.url ? { url: live.url, command: liveConfig().command } : null,
            pages,
            pagesHome: pagesHome(),
            sections: listSections(pages),
            refs: listRefs(),
            parts: listParts(),
            components: found.components,
            styles,
            tokens,
            preview: previewState(root)
          }));
        } catch (err) {
          server.config.logger.warn('[design book] could not write CLAUDE.md: ' + err.message);
        }
      };

      const writeIndex = async () => {
        if (setupNeeded()) return;
        try {
          const mod = await server.ssrLoadModule(VIRTUAL_CATALOG);
          writeJson(dir('studio.json'), {
            generated: new Date().toISOString(),
            note: 'Generated by the Design Studio extension. Do not edit.',
            studio: config().name || path.basename(repoRoot),
            board: boardPath(),
            repo: repoRoot,
            sections: listSections(listPages()).map(b => ({ name: b.name, frames: b.frames })),
            parts: listParts(),
            pages: listPages().map(p => ({ id: p.id, kind: p.kind, source: p.source, file: p.file })),
            components: mod.index.components
          });
        } catch (err) {
          server.config.logger.warn('[studio] could not write studio.json: ' + err.message);
        }
      };
      writeIndex();

      const cfg = liveConfig();
      if (cfg) {
        live = new LiveSource({
          cwd: cfg.cwd,
          command: cfg.command,
          log: line => server.config.logger.info(line)
        });
        live.start().then(async port => {
          // A port with nothing behind it is worse than none: every frame would point at
          // an address that answers nothing and the board would look empty for no stated
          // reason.
          if (!port || !live.url) {
            live.status = 'failed';
            server.config.logger.warn(`[live] ${cfg.command} did not leave a dev server to show. See the output above.`);
            return;
          }
          server.config.logger.info(`[live] ${cfg.command} is on ${live.url}`);
          // The board waits for "running", so it is held back until the routes are known:
          // handing it an unchecked route shows that framework's 404 page in every frame.
          live.status = 'routing';
          const wanted = cfg.routes || discoverRoutes(cfg.cwd);
          live.routes = await routesWithin(live.url, wanted);
          live.status = 'running';
          boardChanged();
          server.config.logger.info(`[live] ${live.routes.length} routes: ${live.routes.join(' ')}`);
          await writeIndex();
          writeRulesFile();
          watchProject(cfg.cwd);
          checkLink(line => server.config.logger.warn(line));
          server.ws.send({ type: 'custom', event: 'studio:live', data: { url: live.url } });
        }).catch(err => {
          // Nothing caught this, so a dev server that failed to start, or a project whose
          // routes could not be read, left the board saying "starting" with nothing behind
          // it. It says it failed now, and why, and the board stops waiting.
          if (live.status === 'starting' || live.status === 'routing' || live.status === 'idle') live.status = 'failed';
          live.why = err && err.message ? err.message : String(err);
          server.config.logger.warn(`[live] ${cfg.command} could not be shown: ${live.why}`);
          try { server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'live' } }); } catch (_) {}
        });
        server.httpServer?.on('close', () => live && live.stop());
      }

      const watchProject = root => {
        const interesting = [
          'src/pages', 'src/components', 'src/layouts', 'src/styles', 'src/content',
          'app', 'pages', 'components', 'styles', 'public'
        ];
        for (const rel of interesting) {
          const full = path.join(root, rel);
          if (fs.existsSync(full)) server.watcher.add(full);
        }
        server.config.logger.info('[design book] watching the project for new routes and components');
      };

      server.httpServer?.on('listening', () => {
        const at = server.httpServer.address();
        if (at && typeof at === 'object') servePort = at.port;
        // The address this board answers on, written where anything working in this repo
        // can read it. An agent in a terminal can then ask the board to do a thing in one
        // line instead of reading its way to the same answer.
        try { fs.writeFileSync(dir('.port'), String(servePort) + '\n'); } catch (_) {}
      });

      // Gone when the board is gone, so nobody talks to a port that answers something
      // else now. Only if it is still ours: a second window on the same board writes its
      // own port here, and the first one closing took that away, leaving a live board that
      // no agent could find.
      server.httpServer?.on('close', () => {
        try {
          if (servePort && fs.readFileSync(dir('.port'), 'utf8').trim() === String(servePort)) fs.unlinkSync(dir('.port'));
        } catch (_) {}
      });

      // An agent asks for a check by writing `.designbook/.check`. The folder is watched
      // already; this picks the ask up and starts the work.
      const takeAsk = () => {
        const ids = asked();
        if (!ids.length) return;
        try { fs.unlinkSync(dir('.check')); } catch (_) {}
        server.config.logger.info(`[design book] checking ${ids.length} frame(s)`);
        queueCheck(ids).then(() => {
          server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'checked' } });
        });
        server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'checking' } });
      };
      // Looked for, not watched for.
      //
      // These two are how an agent in a terminal talks to the board, and they are
      // dotfiles, which the dev server's watcher does not report. So they are checked a
      // second at a time: two stats, which costs nothing, and it never misses one.
      //
      // Whether the file has expired is part of what is compared, so a frame left marked by
      // an agent that has gone is let go the second its quarter of an hour is up, without
      // waiting for anything else to happen.
      const stamp = f => {
        try {
          const st = fs.statSync(f);
          return `${st.mtimeMs}|${Date.now() - st.mtimeMs > WORKING_FOR ? 'old' : ''}`;
        } catch (_) { return ''; }
      };
      let lastWorking = stamp(dir('.working'));
      let wasWorking = working();
      const listen = setInterval(() => {
        const now = stamp(dir('.working'));
        if (now !== lastWorking) {
          const before = wasWorking;
          wasWorking = working();
          lastWorking = now;
          // Whoever was working has stopped: look over what they left.
          for (const id of before.filter(x => !wasWorking.includes(x))) checkSoon(id);
          server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'working' } });
        }
        if (fs.existsSync(dir('.check'))) takeAsk();
      }, 1000);
      server.httpServer?.on('close', () => clearInterval(listen));
      takeAsk();

      server.watcher.add(studioRoot);
      server.watcher.add(boardPath());
      writeRulesFile();
      const invalidateCatalog = () => {
        const mod = server.moduleGraph.getModuleById(RESOLVED_CATALOG);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: 'full-reload' });
        writeIndex();
      };
      const isComponent = file => file.startsWith(dir('components') + path.sep) && file.endsWith('.jsx');
      const inProject = file => file.startsWith(projectRoot() + path.sep);
      // What this server writes itself. Watching these and rebuilding from them is a
      // loop: every rebuild writes them again, so the board would rescan the project,
      // re-probe every route and tell every window that something changed, several times
      // a second, for as long as it was open. It was the slowest thing here and the
      // reason frames would not sit still.
      const mine = file => file === dir('studio.json') || file === rulesPath() || file === dir('CLAUDE.md')
        || file === dir('checks.json') || file === dir('.port');

      // Every change to the board, committed to the branch you are on and pushed to that
      // branch's remote. It fetches nothing, never forces, and only ever names the board's
      // own files.
      const offWhy = () => (gitMode() === 'private'
        ? 'Private: nothing is committed, and git does not see the board.'
        : 'Nothing is committed. The board is saved to disk only.');
      // Private is a promise about this clone, so it is made again each time the board
      // opens: a fresh clone has an ignore file with nothing in it.
      if (gitMode() === 'private' && !setupNeeded()) hidden = keepMode.hideFromGit(boardPath(), studioRoot, true);
      history = createHistory({
        boardFile: boardPath(),
        studioRoot,
        log: line => server.config.logger.info(line),
        debounce: Number(process.env.STUDIO_HISTORY_DEBOUNCE) || 4000,
        saving: ['push', 'local'].includes(gitMode()),
        offWhy: offWhy,
        pushing: gitMode() === 'push'
      });
      history.onChange(s => { try { server.ws.send({ type: 'custom', event: 'studio:history', data: s }); } catch (_) {} });
      server.httpServer && server.httpServer.on('close', () => history.stop());
      server.httpServer && server.httpServer.on('close', () => { astro.stop(); });
      // The project's own design system, as the variables the kit reads, kept current with the
      // code. Started with the board rather than at the first frame, because starting it costs
      // a tenth of a second and waiting for it at the first frame is a tenth of a second
      // somebody spends looking at an empty rectangle.
      // The variables and the app's own faces together: a page drawn in the system font is
      // wrong in the same way a page drawn in the wrong pink is, and both are read from the
      // project rather than guessed.
      function freshenTokens() {
        try {
          const css = systemCss();
          const changed = css !== astro.tokens;
          astro.setTokens(css);
          return changed;
        } catch (_) { return false; }
      }
      freshenTokens();
      astro.start();
      server.httpServer && server.httpServer.once('listening', () => setTimeout(() => history.start(), 1500));
      // The same thing for the board file, which is written by hand as well as by us, so
      // it is what the file says rather than which file it is that decides.
      const ourOwnSave = file => file === boardPath() && textOf(file) === ownSave;
      const matters = file =>
        !mine(file) && !ourOwnSave(file)
        && (inProject(file) || file.startsWith(studioRoot + path.sep) || file === boardPath());

      // A frame's picture is thrown away the moment the page behind it changes, which is
      // the same moment the live frame is rebuilt. Kept, it is a picture of work that has
      // been replaced, and a board zoomed out past reading distance shows nothing but
      // pictures: 42 of 57 frames on the dev-kit board stood an hour or two behind their
      // own files, with the titles and sections all correct and no way to tell
      // (KNOWN-ISSUES 7). Thrown away, the frame has no picture, and a frame with no
      // picture asks for one.
      const staleFrames = file => {
        for (const id of framesFrom(file)) {
          forgetPoster(posterRoot(), id);
          checkSoon(id);
        }
      };

      // Anything the watcher reports, other than the files this server writes about itself,
      // may change what the board shows, so what is held between polls is let go.
      server.watcher.on('all', (_, file) => { if (!mine(file)) boardChanged(); });
      server.watcher.on('change', file => {
        history.touched();
        if (isComponent(file) || file.endsWith('catalog.jsx')) return invalidateCatalog();
        if (matters(file)) {
          refresh('change', inProject(file));
          staleFrames(file);
        }
      });
      server.watcher.on('add', file => {
        history.touched();
        if (isComponent(file)) return invalidateCatalog();
        if (matters(file)) {
          refresh('add', inProject(file));
          staleFrames(file);
        }
      });
      server.watcher.on('unlink', file => {
        history.touched();
        if (isComponent(file)) return invalidateCatalog();
        if (matters(file)) refresh('unlink', inProject(file));
      });

      server.middlewares.use('/__api', (req, res, next) => {
        const url = new URL(req.url, 'http://localhost');
        const q = url.searchParams;
        const route = url.pathname.replace(/\/+$/, '') || '/';
        const send = (value, code = 200) => { res.writeHead(code, JSONH); res.end(JSON.stringify(value)); };
        const body = () => new Promise(resolve => {
          let raw = '';
          req.on('data', c => (raw += c));
          req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); } });
        });

        (async () => {
          if (route === '/project') {
            const found = project();
            const root = projectRoot();
            return send({
              root,
              components: found.components,
              styles: stylesFor(),
              liveUrl: live && live.url ? live.url : '',
              preview: previewState(root)
            });
          }

          // Previews need one file in the project, so turning them on is a decision the
          // person makes, and turning them off removes it again.
          if (route === '/preview/enable' && req.method === 'POST') {
            const root = projectRoot();
            const css = project().styles[0] && project().styles[0].file;
            projectCache.value = null;
            const state = enablePreview(root, css);
            writeExperimentRoute(root, studioRoot);
            return send({ ...state, experiments: experimentState(root) });
          }
          if (route === '/preview/disable' && req.method === 'POST') {
            projectCache.value = null;
            const state = disablePreview(projectRoot());
            removeExperimentRoute(projectRoot());
            return send({ ...state, experiments: experimentState(projectRoot()) });
          }

          // Tokens are editable from the canvas as well as by Claude: both end up
          // changing the same line of the project's own stylesheet.
          // Everything the project uses, not only what it declared as a token.
          if (route === '/palette') {
            const root = projectRoot();
            return send({ root, ...paletteFor(root) });
          }

          if (route === '/tokens' && req.method === 'PUT') {
            const { file: rel, scope, name, value } = await body();
            const root = projectRoot();
            const target = path.resolve(root, rel || (stylesFor()[0] || {}).file || '');
            const withSep = root.endsWith(path.sep) ? root : root + path.sep;
            if (!target.startsWith(withSep)) return send({ error: 'outside the project' }, 403);
            const result = writeCustomProperty(target, { scope: scope || '', name, value });
            if (!result.ok) return send(result, 400);
            projectCache.value = null;
            return send({ ok: true });
          }

          if (route === '/tokens') {
            const root = projectRoot();
            const rel = q.get('file') || (stylesFor()[0] || {}).file;
            if (!rel) return send({ file: '', tokens: { colours: [], lengths: [], fonts: [], other: [] } });
            const target = path.resolve(root, rel);
            const withSep = root.endsWith(path.sep) ? root : root + path.sep;
            if (!target.startsWith(withSep)) return send({ error: 'outside the project' }, 403);
            const properties = readCustomProperties(target);
            return send({ file: rel, count: properties.length, tokens: groupTokens(properties) });
          }

          if (route === '/live') {
            const cfg = liveConfig();
            return send({
              configured: !!cfg,
              status: live ? live.status : 'idle',
              url: live ? live.url : '',
              cwd: cfg ? cfg.cwd : '',
              command: cfg ? cfg.command : '',
              why: live && live.why ? live.why : '',
              output: live ? live.output.slice(-20).join('') : ''
            });
          }

          // Is this frame's page actually being served?
          //
          // A frame must never show a framework's error page. That page is the dev
          // server talking to a developer about its own internals; on a board it reads
          // as though the design is broken. So the board asks first and shows that the
          // page is coming until it is really there.
          if (route === '/ready' && q.get('page')) {
            const found = findFrame(q.get('page'));
            if (!found) return send({ ok: false, status: 0, why: noFrame(q.get('page')) });
            if (!found.url) return send({ ok: true, status: 200 });

            const url = found.url.startsWith('http')
              ? found.url
              : `http://${req.headers.host || 'localhost:' + servePort}${found.url}`;

            return send(await served(url));
          }


          // ── reading a frame, one element at a time ────────────────────────────
          //
          // The board cannot look inside a frame running a project's own dev server, so the
          // headless browser opens the same address at the same width and reads that. A
          // session keeps one frame open for a couple of minutes, so asking about a second
          // element does not draw the page again. See inspect.js.
          if (/^\/(scan|warm|element|audit|shot|remember|compare|undo|redo)/.test(route) && req.method === 'POST') {
            const asked = await body();
            const found = findFrame(asked.page);
            const gone = route === '/compare' || route === '/undo' || route === '/redo';
            if (!gone && !found) return send({ error: noFrame(asked.page) }, 404);
            if (!gone && !found.url) return send({ error: 'this frame has no page to read' }, 404);
            const shots = path.join(cacheRoot(studioRoot), 'shots');
            const toUrl = f => (f.url.startsWith('http') ? f.url : `http://${req.headers.host || 'localhost:' + servePort}${f.url}`);
            const open = fresh => {
              const key = `${found.id}|${found.frame.width}x${found.frame.height}`;
              if (fresh) forgetSessions(key);
              return inspectSession({ key, url: toUrl(found), width: found.frame.width, height: found.frame.height });
            };
            const screen = found && (!found.sized || isScreenSize(found.frame.width, found.frame.height));
            // A frame that was reloaded, or taken away, closes the page that was open on it
            // while a question was still being asked of it. The question is asked again, once,
            // of a page that is open.
            const retry = async job => {
              try { return await job(); } catch (err) {
                if (!found || !/detached|closed|Session|Target|Protocol/i.test(String(err.message))) throw err;
                forgetSessions(`${found.id}|`);
                return job();
              }
            };
            // An element named by where it is (the board read the page itself, so its numbers are
            // not the server's), or by the number the server's own scan gave it.
            const idx = async (find, i) => (find && Array.isArray(find.path)
              ? retry(async () => locate(await open(), find))
              : Number(i));
            const marksOf = async list => (Array.isArray(list)
              ? Promise.all(list.map(async m => ({ i: await idx(m.find, m.i), n: Number(m.n) || 0 })))
              : []);
            try {
              // Only opens the page, so the first question is not the one that pays for it.
              if (route === '/warm') {
                open().catch(() => {});
                return send({ ok: true });
              }
              if (route === '/scan') {
                return send({ ok: true, ...(await retry(async () => inspectScan(await open(asked.fresh)))) });
              }
              if (route === '/element') {
                return send(await retry(async () => inspectDetail(await open(), await idx(asked.find, asked.i), { root: projectRoot(), studioRoot })));
              }
              if (route === '/audit') {
                return send(await retry(async () => auditElement(await open(), await idx(asked.find, asked.i), { screen, touch: screen && found.frame.width <= 500 })));
              }
              if (route === '/shot') {
                const lead = await idx(asked.find, asked.i);
                const marks = await marksOf(asked.marks);
                const made = await retry(async () => shotElement(await open(), {
                  i: lead, mode: asked.mode, pad: Number(asked.pad) || 8, dir: shots,
                  marks,
                  label: asked.label || found.title
                }));
                return send(made.stale ? { stale: true } : { ok: true, ...made });
              }
              if (route === '/shot/rect') {
                return send({ ok: true, ...(await retry(async () => shotRect(await open(), { x: Number(asked.x), y: Number(asked.y), w: Number(asked.w), h: Number(asked.h), dir: shots, label: asked.label || found.title }))) });
              }
              if (route === '/shot/states') {
                const made = await retry(async () => shotStates(await open(), { i: await idx(asked.find, asked.i), dir: shots, label: asked.label || found.title }));
                return send(made.stale ? { stale: true } : { ok: true, ...made });
              }
              if (route === '/shot/sizes') {
                const widths = (Array.isArray(asked.widths) && asked.widths.length ? asked.widths : [390, 768, 1440])
                  .map(Number).filter(n => n >= 200 && n <= 4000).slice(0, 6);
                const made = await shotSizes({ url: toUrl(found), widths, find: asked.find || {}, height: found.frame.height, dir: shots, label: asked.label || found.title });
                return send(made.none ? { none: true, missing: made.missing } : { ok: true, ...made });
              }

              // Remembering how an element looked, and the files as they were.
              const remembered = path.join(cacheRoot(studioRoot), 'remembered');
              const itemFile = id => path.join(remembered, String(id).replace(/[^\w-]/g, '') + '.json');
              const readItem = id => { try { return JSON.parse(fs.readFileSync(itemFile(id), 'utf8')); } catch (_) { return null; } };
              const writeItem = item => { fs.mkdirSync(remembered, { recursive: true }); fs.writeFileSync(itemFile(item.id), JSON.stringify(item)); };

              if (route === '/remember') {
                const live = await retry(async () => open());
                const at = await idx(asked.find, asked.i);
                const d = await inspectDetail(live, at, { root: projectRoot(), studioRoot });
                if (d.stale) return send({ stale: true });
                const shot = await shotElement(live, { i: at, mode: 'element', dir: shots, label: 'before' });
                const snap = await gitSnapshot(projectRoot());
                const item = {
                  id: Date.now().toString(36), page: found.id, label: asked.label || d.tag, at: Date.now(),
                  frame: { width: found.frame.width, height: found.frame.height },
                  find: { path: d.path, selector: d.selector, text: (d.text || '').slice(0, 60), tag: d.tag },
                  shot: { name: shot.name, file: shot.file }, git: snap, source: d.source
                };
                writeItem(item);
                return send({ ok: true, id: item.id, git: !!snap });
              }

              const item = readItem(asked.id);
              if (!item) return send({ error: 'nothing remembered under that name' }, 404);
              const there = listPages().find(p => p.id === item.page);

              if (route === '/compare') {
                if (!there || !there.url) return send({ error: 'that frame is gone' }, 404);
                const now = await shotAgain({ url: toUrl(there), width: item.frame.width, height: item.frame.height, find: item.find });
                const before = fs.readFileSync(item.shot.file);
                const sheet = await sheetOf([{ label: 'Before', bytes: before }, ...(now ? [{ label: `Now  ${now.size}`, bytes: now.bytes }] : [])]);
                const diff = item.git ? await gitSince(item.git) : null;
                return send({
                  ok: true, sheet: keepPicture(shots, 'compare', sheet), gone: !now,
                  git: !!item.git, changed: diff ? diff.changed : [], added: diff ? diff.added : [],
                  undone: item.undone || null
                });
              }
              if (route === '/undo') {
                if (!item.git) return send({ error: 'this project is not in git, so there is nothing to go back to' }, 400);
                const files = Array.isArray(asked.files) ? asked.files.map(String) : [];
                const done = await gitRestore(item.git, files);
                item.undone = { files: done.restored, redo: done.redo };
                writeItem(item);
                return send({ ok: true, restored: done.restored });
              }
              if (route === '/redo') {
                if (!item.undone || !item.undone.redo) return send({ error: 'nothing to bring back' }, 400);
                const done = await gitRestore({ root: item.git.root, hash: item.undone.redo, untracked: [] }, item.undone.files);
                item.undone = null;
                writeItem(item);
                return send({ ok: true, restored: done.restored });
              }
            } catch (err) {
              return send({ error: err.message }, 500);
            }
          }

          // A picture the board has made, to paste or to look at. Only from the folder they
          // are kept in.
          if (route === '/shotfile' && q.get('name')) {
            const file = path.join(cacheRoot(studioRoot), 'shots', path.basename(q.get('name')));
            if (!fs.existsSync(file)) { res.writeHead(404, JSONH); return res.end('{}'); }
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
            return res.end(fs.readFileSync(file));
          }
          // A picture made in the board itself (a note drawn on one, two put side by side) is
          // kept the same way, so it can be pasted the same way.
          if (route === '/shot/save' && req.method === 'PUT') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const bytes = Buffer.concat(chunks);
            if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) return send({ error: 'a PNG is needed' }, 400);
            return send({ ok: true, ...keepPicture(path.join(cacheRoot(studioRoot), 'shots'), q.get('label') || 'picture', bytes) });
          }
          if (route === '/remembered' && q.get('page')) {
            const folder = path.join(cacheRoot(studioRoot), 'remembered');
            let items = [];
            try {
              items = fs.readdirSync(folder).filter(f => f.endsWith('.json'))
                .map(f => JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')))
                .filter(i => i.page === q.get('page'))
                .sort((a, b) => b.at - a.at)
                .map(i => ({ id: i.id, label: i.label, at: i.at, selector: i.find && i.find.selector, git: !!i.git, undone: !!i.undone }));
            } catch (_) {}
            return send({ items });
          }

          // Read everything again, and draw every frame again.
          //
          // The button in the corner used to call the repo scan and then re-read the board
          // document, which left every frame showing the page it had already loaded: the
          // board said it had refreshed and what you were looking at had not. This is the
          // same path a change on disk takes, so one press does what saving a file does.
          if (route === '/reload' && req.method === 'POST') {
            try { server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'asked' } }); } catch (_) {}
            return send({ ok: true });
          }

          // The board's own history on the branch you are on.
          if (route === '/history' && req.method === 'GET') {
            return send({
              ...history.state, ...(await history.list()),
              // The way this board keeps history, the least strict way the editor allows
              // it, and how many of its files git already carried when it was hidden.
              mode: gitMode(), floor: editorMode(), tracked: (hidden && hidden.tracked) || 0,
              hideWhy: hidden && !hidden.ok ? hidden.why : ''
            });
          }
          if (route === '/history/revert' && req.method === 'POST') {
            const { sha } = await body();
            const back = await history.revert(String(sha || ''));
            boardChanged();
            // The files on disk changed, so every frame is reading an older page now.
            if (back.ok) { try { server.ws.send({ type: 'custom', event: 'studio:changed', data: {} }); } catch (_) {} }
            return send(back);
          }

          // A frame's picture, and asking for one to be drawn.
          //
          // GET is the picture if there is one. POST draws it if there is not (or if the
          // frame has changed since), and answers when it is done, so the board asks once
          // and then fetches. Drawing is queued, newest ask first, one page at a time.
          if (route === '/poster' && req.method === 'GET' && q.get('page')) {
            const have = readPoster(posterRoot(), (findFrame(q.get('page')) || { id: q.get('page') }).id);
            // `stale` takes the last picture even when the page has moved on since: a
            // frame being drawn again shows how it looked a moment ago, under a shimmer,
            // rather than an empty card.
            const old = q.get('stale') === '1';
            if (!have || (!old && !posterCurrent(have.meta))) { res.writeHead(404, JSONH); return res.end('{}'); }
            // What is on disk is remembered for a moment (posters.js), so the picture may
            // have been thrown away since by another window: that is no picture, not an error.
            let bytes;
            try { bytes = fs.readFileSync(have.file); } catch (_) { res.writeHead(404, JSONH); return res.end('{}'); }
            res.writeHead(200, {
              'Content-Type': have.kind === 'png' ? 'image/png' : 'image/jpeg',
              'Cache-Control': 'no-store'
            });
            return res.end(bytes);
          }
          if (route === '/poster' && req.method === 'POST') {
            const { page: askedFor, again } = await body();
            const found = findFrame(askedFor);
            if (!found) return send({ ok: false, why: noFrame(askedFor) }, 404);
            if (!found.url) return send({ ok: false, why: 'this frame has no page to draw' }, 404);
            const id = found.id;
            const url = found.url.startsWith('http')
              ? found.url
              : `http://${req.headers.host || 'localhost:' + servePort}${found.url}`;
            if (again) forgetPoster(posterRoot(), id);
            const want = {
              width: found.frame.width, height: found.frame.height, changed: found.changed || 0,
              bezel: found.bezel !== false, look: posterLook(), path: found.path || ''
            };
            const have = readPoster(posterRoot(), id, want);
            if (have && have.fresh) return send({ ok: true, ...have.meta });

            // Answered at once, and told over the socket when it is drawn. A browser keeps six
            // connections to one address, and a board of eighty frames asking for eighty
            // pictures that each take seconds would hold every one of them, with everything
            // else the board asks for waiting behind.
            ensurePoster({
              root: posterRoot(),
              id,
              shot: { url, width: found.frame.width, height: found.frame.height },
              want,
              ready: () => served(url).then(v => v.ok)
            }).then(answer => {
              // The picture was taken at the page's own height. If the frame was a
              // different height, the frame was wrong, and leaving it wrong means the
              // board draws a tall empty box with the screen in a strip at the top. The
              // height is taken here rather than waiting for somebody to pan to the frame
              // at a readable zoom, because a frame nobody has visited is exactly the one
              // that was broken.
              //
              // Not for a frame whose height somebody chose: a fixed size is a decision,
              // and what does not fit in it is meant to be cropped.
              if (answer.ok && answer.height && !found.sized && answer.height !== found.frame.height) {
                try {
                  const doc = readBoard();
                  const keep = { ...(doc.frames[id] || {}) };
                  keep.width = found.frame.width;
                  keep.height = answer.height;
                  doc.frames[id] = keep;
                  writeBoard(doc);
                  ownSave = textOf(boardPath());
                } catch (_) {}
              }
              server.ws.send({ type: 'custom', event: 'studio:poster', data: { id, ok: !!answer.ok, at: answer.at || 0 } });
            }).catch(() => {});
            return send({ queued: true });
          }

          // Asked by every open board every few seconds, so it is kept to what is already
          // held: the frames (listPages), the board file read once, every picture's meta from
          // memory (posters.js) and the look every picture is compared with (posterLook).
          if (route === '/studio') {
            const pages = listPages();
            const doc = readBoard();
            const busy = workingState();
            return send({
              root: studioRoot,
              repo: repoRoot,
              board: boardPath(),
              name: doc.name || path.basename(repoRoot),
              setup: { needed: setupNeeded(), running: settingUp, repo: repoRoot },
              working: busy.ids,
              // When `.designbook/.working` was last written (0 when there is none), and the
              // frames an expired one still names: an agent that went away mid-design. The
              // board can offer to clear them with PUT /__api/working.
              workingSince: busy.since,
              workingStale: busy.left,
              checking: [...checking],
              checks: readChecks(),
              // `poster` is when its picture was drawn, so a frame asks for the picture
              // only if there is one, and draws one if there is not.
              pages: pages.map(p => {
                if (!p.url) return p;
                const have = readPoster(posterRoot(), p.id);
                // The file as well, so the editor's sidebar can show the picture straight
                // from disk rather than asking for it again every time its list is drawn.
                if (!have) return p;
                return posterCurrent(have.meta, p.changed || 0)
                  ? { ...p, poster: have.meta.at, posterFile: have.file }
                  // Out of date but there: the last look, shown while the new one is drawn.
                  : { ...p, lastLook: have.meta.at || 1, lastLookFile: have.file };
              }),
              sections: listSections(pages).map(({ id, name, frames }) => ({ id, name, frames })),
              // Sections side by side ('across', the default) or one under another ('down').
              // Unchosen, a board of phone screens stacks its sections and anything wider
              // puts them side by side: a row of phones reads across, a row of desktop
              // pages runs off the edge of any screen.
              arrange: (() => {
                if (doc.arrange === 'down' || doc.arrange === 'across') return doc.arrange;
                const sized = pages.filter(p => p.frame && p.frame.width);
                const phones = sized.filter(p => p.frame.width <= 600).length;
                return sized.length && phones * 2 >= sized.length ? 'down' : 'across';
              })(),
              // The question the board asks once: put the project's HTML files on it?
              // Unanswered and the project has some, the board asks.
              targets: targetsFor(doc),
              targetLine: Object.fromEntries([['', targetsLine(targetsFor(doc))], ...listSections(pages).map(b => [b.id, targetsLine(targetsFor(doc, b.id))])]),
              scanHtml: typeof doc.scanHtml === 'boolean' ? doc.scanHtml : null,
              htmlFiles: htmlCount(),
              refs: list(dir('refs')).length,
              live: {
                configured: !!(doc.live && doc.live.command),
                status: live ? live.status : 'idle',
                url: live ? live.url : '',
                why: live && live.why ? live.why : ''
              }
            });
          }

          // Looking for something across the whole board.
          //
          // The name of a frame first, because that is what somebody remembers. Then
          // what is written inside one: the file behind each frame is read and the
          // matching lines come back with it, so a word from a headline finds the screen
          // it is on. Reading is capped on every side, because this runs on every
          // keystroke.
          // The sentence a word was found in, or nothing.
          //
          // What is searched is the page's own file, because that is where its copy is:
          // in this codebase a screen's words are props and strings, not text between
          // tags, so stripping the markup would throw the copy away with it. So the line
          // is broken into the pieces a person could read, the quoted strings and the
          // text between tags, and a piece is only an answer if it reads as a sentence
          // rather than as code: no tags, no braces, no addresses, no data, and a space
          // in it somewhere.
          const sentenceIn = (line, needle) => {
            // A note to whoever is reading the file is not something anybody sees on the
            // screen. These pages carry long comments describing the design, and every
            // one of them would answer every search.
            if (/^\s*(\/\/|\/\*|\*|<!--|#\s)/.test(line)) return '';
            // What a person could read on the screen is either inside quotes, where a
            // prop and a string keep their copy, or between tags, where markup keeps
            // it. A line that is neither is code, however much it reads like English.
            const pieces = [];
            const quoted = line.match(/'[^']{2,200}'|"[^"]{2,200}"|`[^`]{2,200}`/g) || [];
            for (const piece of quoted) pieces.push(piece.slice(1, -1));
            if (/<[^>]*>/.test(line)) for (const piece of line.split(/<[^>]*>/)) pieces.push(piece);
            const reads = piece => {
              const t = String(piece).trim();
              if (t.length < 3 || !t.toLowerCase().includes(needle)) return false;
              if (!/\s/.test(t)) return false;                       // one token is a name, not a sentence
              if (/[<>{};]|\$\{|=>|:\/\/|data:|var\(|--|\*\/|\/\*|\bconst\b|\bimport\b|\bclass=|\bsrc=/.test(t)) return false;
              if (!/[A-Za-z]{2}/.test(t)) return false;
              // Mostly letters and the marks that go with them, rather than symbols.
              const letters = (t.match(/[A-Za-z0-9 ,.'’!?%:;()\-—–]/g) || []).length;
              return letters / t.length > 0.9;
            };
            const found = pieces.map(x => String(x).trim()).filter(reads);
            if (!found.length) return '';
            return found.sort((a, b) => b.length - a.length)[0].replace(/\s+/g, ' ').slice(0, 120);
          };

          if (route === '/find') {
            const asked = String(q.get('q') || '').trim();
            if (asked.length < 2) return send({ titles: [], inside: [] });
            const needle = asked.toLowerCase();
            const pages = listPages();

            const titles = pages
              .filter(page => String(page.title || '').toLowerCase().includes(needle))
              .slice(0, 12)
              .map(page => ({ id: page.id, title: page.title, where: page.sourceFile || page.file || '' }));

            const named = new Set(titles.map(t => t.id));
            const inside = [];
            let read = 0;
            for (const page of pages) {
              if (inside.length >= 12 || read >= 200) break;
              const rel = page.sourceFile || page.file;
              if (!rel) continue;
              const file = path.resolve(studioRoot, rel);
              let text = '';
              try {
                if (fs.statSync(file).size > 300000) continue;
                text = fs.readFileSync(file, 'utf8');
              } catch (_) { continue; }
              read++;
              if (!text.toLowerCase().includes(needle)) continue;

              const hits = [];
              const lines = text.split('\n');
              // A note that runs over ten lines is a note on every one of them, and only
              // the first starts with a slash, so where the file is is tracked as it is
              // read rather than guessed at line by line.
              let noting = false;
              for (let i = 0; i < lines.length && hits.length < 3; i++) {
                const opens = lines[i].lastIndexOf('/*');
                const closes = lines[i].lastIndexOf('*/');
                const wasNoting = noting;
                if (opens > closes) noting = true;
                else if (closes > opens) noting = false;
                if (wasNoting) continue;
                if (!lines[i].toLowerCase().includes(needle)) continue;
                // Only what somebody would read on the screen. A page is a file, so the
                // word is as likely to be in a class name, an import, a colour or a
                // base64 image as in the copy, and a line of markup handed back as the
                // answer tells you nothing about the design.
                const said = sentenceIn(lines[i], needle);
                if (!said) continue;
                hits.push({ line: i + 1, text: said });
              }
              if (hits.length) {
                inside.push({ id: page.id, title: page.title, where: rel, named: named.has(page.id), hits });
              }
            }
            return send({ titles, inside });
          }

          // How tall a frame's page really is, drawn and measured in a real browser.
          // A page of the board's own is at this server's address; a page of the
          // project's is at its dev server's.
          if (route === '/measure' && req.method === 'POST') {
            const asked = await body();
            const url = String(asked.url || '');
            const full = url.startsWith('/') ? `http://localhost:${servePort}${url}` : url;
            if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+\//.test(full)) {
              return send({ error: 'a local address is needed' }, 400);
            }
            try {
              const found = await measureHeight({
                url: full,
                width: Number(asked.width) || 1440,
                viewport: Number(asked.viewport) || 900,
                // Each height on the way, so the frame grows while the page loads.
                onHeight: asked.id
                  ? height => server.ws.send({ type: 'custom', event: 'studio:measure', data: { id: String(asked.id), height } })
                  : null
              });
              return send(found);
            } catch (err) {
              server.config.logger.warn('[studio] could not measure ' + full + ': ' + err.message);
              return send({ error: err.message }, 500);
            }
          }

          // The setup pass, with its progress coming from the work rather than from a
          // timer: every step the walk, the conversions and the reading actually take is
          // sent as it happens, over the same socket the board hears about changes on.
          if (route === '/setup' && req.method === 'POST') {
            if (settingUp) return send({ error: 'it is already running' }, 409);
            settingUp = true;
            const tell = data => server.ws.send({ type: 'custom', event: 'studio:setup', data });
            try {
              const summary = await runSetup({
                repoRoot,
                studioRoot,
                boardFile: boardPath(),
                name: path.basename(repoRoot).replace(/^\d+-/, ''),
                canCompile,
                // A board that said no to the project's HTML files is not given them.
                html: readBoard().scanHtml !== false,
                say: tell
              });
              // The board file exists now, so everything derived from it can be written:
              // the rules an agent reads, and the index it reads instead of the files.
              tell({ step: 6, steps: 6, message: 'writing the rules and the index' });
              projectCache.value = null;
              paletteCache.value = null;
              boardChanged();
              // Both were added before they existed, which a watcher cannot follow, so
              // the board's own folder is watched from here on.
              try { server.watcher.add([studioRoot, boardPath()]); } catch (_) {}
              await writeIndex();
              writeRulesFile();
              tell({ step: 6, steps: 6, message: 'the board is ready', summary });
              server.ws.send({ type: 'custom', event: 'studio:changed', data: { reason: 'setup' } });
              return send({ ok: true, ...summary });
            } catch (err) {
              tell({ error: err.message });
              return send({ error: err.message }, 500);
            } finally {
              settingUp = false;
            }
          }

          // What the repo holds, where it holds it: written by the setup pass, so the
          // moodboard can show a project's own pictures without a copy of any of them.
          if (route === '/assets') {
            const doc = readJson(dir('assets.json'), null);
            if (!doc) return send({ images: [], icons: [], logos: [], fonts: [] });
            return send(doc);
          }

          if (route === '/page' && q.get('page')) {
            const file = pagesDir(q.get('page') + '.json');
            if (req.method === 'GET') {
              const doc = readJson(file, null);
              return doc ? send(doc) : send({ error: 'no such screen' }, 404);
            }
            if (req.method === 'PUT') {
              const incoming = await body();
              writeJson(file, { ...readJson(file, emptyPage(q.get('page'))), ...incoming });
              boardChanged();
              return send({ ok: true });
            }
          }

          // A frame made here, at the size that was asked for.
          //
          // It is an ordinary HTML file in .designbook/pages, which works in any repo
          // whatever it is written in, and it declares its own size, so a 1080 x 1920
          // story stays 1080 x 1920 and whatever is designed in it is designed to that.
          if (route === '/frame/new' && req.method === 'POST') {
            const { title, width, height, section, after, grow } = await body();
            const w = Math.max(40, Math.round(Number(width) || 390));
            const h = Math.max(40, Math.round(Number(height) || 844));
            if (!title) return send({ error: 'a name is needed' }, 400);

            // Every new frame is a page written in components, because the board compiles
            // them itself now: a plain HTML file would be the same screen with the chrome,
            // the colours and the type copied into it again.
            const made = placeFrame({ title, section, after, source: named => blankAstro(named, w, h, grow) });
            return send({ ok: true, ...made, width: w, height: h });
          }

          // The kit as a list: what there is, how each one is called, and whole pages to
          // start from. Text by default, because it is read by whoever is about to write a
          // page; `?format=json` for a program.
          if (route === '/kit' && req.method === 'GET') {
            if (q.get('format') === 'json') return send({ components: readKit(), recipes: readRecipes(), parts: listParts() });
            const kind = q.get('kind') || '';
            const name = q.get('name') || '';
            const said = kitText({ kind, name });
            res.statusCode = said ? 200 : 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            const own = !name && listParts().length ? `\n## parts, made on this board (@board/parts/...)\n${listParts().map(p => `- ${p.name}${p.note ? `: ${p.note}` : ''}`).join('\n')}\n` : '';
            return res.end(said ? said + own : `nothing in the kit is called ${name}\n`);
          }

          // A page, or several, from a description: which components, in which order, with
          // what in them. It is written as an ordinary `.astro` file that reads like one a
          // person wrote, put on the board, and drawn once so that an answer of ok means it
          // compiles. `page` fills a frame that is already there, and what it held goes to
          // .trash first. `dry` answers with the file and writes nothing.
          if (route === '/compose' && req.method === 'POST') {
            const asked = await body();
            const list = Array.isArray(asked.pages) ? asked.pages.map(p => ({ ...asked, pages: undefined, ...p })) : [asked];
            if (!list.length || list.length > 12) return send({ error: 'between one and twelve pages at a time' }, 400);
            const parts = listParts().filter(p => p.name.endsWith('.astro')).map(p => p.name.replace(/\.astro$/, ''));
            const planned = list.map(one => {
              const plan = composePage(one, { parts });
              const into = one.page ? findFrame(one.page) : null;
              if (one.page && !into) plan.errors = [...(plan.errors || []), noFrame(one.page)];
              else if (into && !String(into.id).startsWith('exp:')) plan.errors = [...(plan.errors || []), 'only a page made on this board can be filled in; this frame is the project itself'];
              return { one, plan, into };
            });
            const errors = planned.flatMap(({ plan }, i) => (plan.errors || []).map(e => (list.length > 1 ? `page ${i + 1}: ${e}` : e)));
            // All of them or none: half a set of options is a board somebody has to tidy.
            if (errors.length) return send({ error: errors.join('\n'), errors }, 400);
            if (asked.dry) return send({ ok: true, pages: planned.map(({ plan }) => ({ title: plan.title, warnings: plan.warnings, source: plan.source(plan.title) })) });
            const done = [];
            let after = asked.after;
            for (const { one, plan, into } of planned) {
              let made;
              if (into) {
                fs.mkdirSync(dir('.trash'), { recursive: true });
                const kept = `${new Date().toISOString().slice(0, 23).replace(/[:T.]/g, '-')}-${path.basename(into.file)}`;
                fs.copyFileSync(dir(into.file), dir('.trash', kept));
                fs.writeFileSync(dir(into.file), plan.source(into.title));
                boardChanged();
                // The frame is as big as the page says now, not as it was last dragged to.
                const doc = readBoard();
                const saved = doc.frames[into.id];
                if (saved && (saved.width || saved.height)) { delete saved.width; delete saved.height; writeBoard(doc); }
                made = { id: into.id, file: into.file, trashed: `.trash/${kept}` };
              } else {
                made = placeFrame({ title: plan.title, section: one.section, after: one.after || after, source: plan.source });
              }
              after = made.id;
              done.push({ ...made, warnings: plan.warnings });
            }
            for (const one of done) {
              const page = findFrame(one.id);
              const drawn = page && page.url ? await astro.page(page.url.replace(ASTRO_ROUTE, '').replace(/\?.*$/, '')).catch(err => ({ status: 500, html: err.message })) : { status: 0 };
              one.ok = drawn.status === 200;
              if (!one.ok) one.error = String(drawn.html || 'it was not drawn').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
            }
            const ok = done.every(d => d.ok);
            return send(done.length === 1 && !asked.pages ? done[0] : { ok, pages: done }, ok ? 200 : 422);
          }

          // What the design is for: the options, what this board chose, and what each
          // section chose over it. PUT with `section` for one section, without for the board.
          if (route === '/targets') {
            const doc = readBoard();
            if (req.method === 'PUT') {
              const { section, ...given } = await body();
              const { targets, wrong } = cleanTargets(given.targets || given);
              if (wrong.length) return send({ error: wrong.join('; ') }, 400);
              if (section) {
                if (!listSections(listPages()).some(b => b.id === section)) return send({ error: `no section ${section}` }, 404);
                doc.sectionTargets = { ...(doc.sectionTargets || {}) };
                if (Object.keys(targets).length) doc.sectionTargets[section] = targets; else delete doc.sectionTargets[section];
                if (!Object.keys(doc.sectionTargets).length) delete doc.sectionTargets;
              } else if (Object.keys(targets).length) doc.targets = targets;
              else delete doc.targets;
              writeBoard(doc);
              refresh('targets');
            } else if (req.method !== 'GET') return send({ error: 'GET or PUT' }, 405);
            const now = readBoard();
            return send({
              targets: targetsFor(now), sections: now.sectionTargets || {},
              // The instructions as they stand, for the board and for each section with its own.
              says: Object.fromEntries(['', ...Object.keys(now.sectionTargets || {})].map(id => [id, targetLines(targetsFor(now, id)).filter(Boolean).map(l => l.replace(/^- /, '').replace(/[*`]/g, ''))])),
              line: targetsLine(targetsFor(now)), options: targetOptions()
            });
          }

          // The project's own colours, faces and corners in the kit's names, where each one
          // came from, and what somebody set by hand. PUT `{role, value}` sets one, to a
          // colour or to one of the project's names; an empty value gives it back.
          if (route === '/system') {
            if (req.method === 'PUT') {
              const { role, value } = await body();
              if (!ROLES.includes(role)) return send({ error: `role is one of ${ROLES.join(', ')}` }, 400);
              const said = String(value || '').trim();
              if (said && !/^(--[\w-]+|#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab)\([\d\s.,%/a-z-]+\))$/i.test(said)) {
                return send({ error: 'a colour, or one of the project\'s names such as --brand' }, 400);
              }
              const doc = readBoard();
              doc.system = { ...(doc.system || {}) };
              if (said) doc.system[role] = said; else delete doc.system[role];
              if (!Object.keys(doc.system).length) delete doc.system;
              writeBoard(doc);
              boardChanged();
              refresh('system');
            }
            const sys = systemFor(projectRoot());
            const web = sys.web;
            return send({
              kind: sys.kind, set: readBoard().system || {},
              ...(web ? { file: web.file, guessed: web.guessed, hasDark: web.hasDark, light: web.light, dark: web.dark, from: web.from, size: web.size, type: web.type.stacks, names: [...web.own.light.keys()] } : {})
            });
          }

          // A frame as a picture, for anything that leaves the board: a post, a slide, a
          // message to somebody who does not have this open.
          // Thrown away, not destroyed: the file goes to .designbook/.trash, where it can be
          // fished back out. A page of the project is not ours to delete.
          if (route === '/frame/delete' && req.method === 'POST') {
            const { page: askedFor } = await body();
            const found = findFrame(askedFor);
            if (!found) return send({ error: noFrame(askedFor) }, 404);
            const page = found.id;
            if (found.source !== 'canvas') {
              return send({ error: 'this frame is a page of the project; delete it there' }, 400);
            }
            const from = dir(found.file);
            const name = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${path.basename(found.file)}`;
            fs.mkdirSync(dir('.trash'), { recursive: true });
            try { fs.renameSync(from, dir('.trash', name)); }
            catch (err) { return send({ error: err.message }, 500); }
            boardChanged();

            const doc = readBoard();
            doc.sections = (doc.sections || []).map(b => ({
              ...b,
              frames: (b.frames || []).filter(f => f !== page)
            }));
            delete doc.frames[page];
            writeBoard(doc);
            return send({ ok: true, id: page, trashed: `.trash/${name}` });
          }

          if (route === '/check' && req.method === 'POST') {
            const { page, pages } = await body();
            const asked = Array.isArray(pages) ? pages : [page].filter(Boolean);
            if (!asked.length) return send({ error: 'which frame?' }, 400);
            const known = listPages();
            const named = asked.map(a => [a, findFrame(a, known)]);
            const missing = named.filter(([, f]) => !f).map(([a]) => String(a));
            if (missing.length === named.length) return send({ error: noFrame(missing[0]), missing }, 404);
            const ids = [...new Set(named.filter(([, f]) => f).map(([, f]) => f.id))];
            await queueCheck(ids);
            const all = readChecks();
            return send({
              ok: true,
              checks: Object.fromEntries(ids.map(i => [i, all[i]])),
              ...(missing.length ? { missing, why: noFrame(missing[0]) } : {})
            });
          }

          if (route === '/working') {
            if (req.method === 'GET') return send({ working: working() });
            if (req.method === 'PUT') {
              const { ids } = await body();
              const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
              if (list.length) fs.writeFileSync(dir('.working'), list.join('\n') + '\n');
              else { try { fs.unlinkSync(dir('.working')); } catch (_) {} }
              return send({ ok: true, working: list });
            }
          }

          // Moving a frame: into another section, or to another place in the one it is in.
          //
          // One call, rather than reading every section, editing the list and putting the
          // whole thing back. That round trip is the expensive part when an agent is the
          // one moving frames, and the list it would have to carry grows with the board.
          if (route === '/frame/move' && req.method === 'POST') {
            const { page: askedFor, section, after: afterAsked, to } = await body();
            const pages = listPages();
            const moving = findFrame(askedFor, pages);
            if (!moving) return send({ error: noFrame(askedFor) }, 404);
            const page = moving.id;
            // The frame to land behind is named the same ways; 'start' and '' keep their meaning.
            const after = afterAsked === undefined || afterAsked === null || afterAsked === '' || afterAsked === 'start'
              ? afterAsked
              : ((findFrame(afterAsked, pages) || { id: String(afterAsked) }).id);
            if (section === undefined && after === undefined && to === undefined) {
              return send({ error: 'say where: a section, a frame to land after, or a place' }, 400);
            }

            const bands = listSections(pages)
              .map(({ id, name, frames, saved }) => ({ id, name, saved, frames: [...frames] }));
            const from = bands.find(b => b.frames.includes(page));

            const asked = section === undefined || section === null || section === '' ? null : String(section);
            let into = asked === null
              ? from
              : bands.find(b => b.id === asked)
                || bands.find(b => b.name.toLowerCase() === asked.toLowerCase());
            if (asked !== null && !into) {
              // A section nobody has made yet is made here, rather than the move failing
              // and asking for a second call to make it first.
              let id = slug(asked) || 'section';
              while (bands.some(b => b.id === id)) id += '-2';
              into = { id, name: asked.slice(0, 60), saved: true, frames: [] };
              bands.push(into);
            }
            if (!into) return send({ error: 'no such section' }, 404);

            if (from) from.frames = from.frames.filter(f => f !== page);
            into.frames = into.frames.filter(f => f !== page);

            // Where it lands: behind a named frame, at a place counted from the left, or
            // at the end, which is where something moved without a place belongs.
            let index = into.frames.length;
            if (after !== undefined && after !== null) {
              if (after === '' || after === 'start') index = 0;
              else {
                const at = into.frames.indexOf(String(after));
                index = at < 0 ? into.frames.length : at + 1;
              }
            } else if (to === 'start') {
              index = 0;
            } else if (to !== undefined && to !== null && to !== 'end') {
              const n = Number(to);
              if (Number.isFinite(n)) index = Math.max(0, Math.min(into.frames.length, Math.round(n)));
            }
            into.frames.splice(index, 0, page);

            const doc = readBoard();
            // A section somebody made stays even when the last frame leaves it; one that
            // was never asked for goes with its frames.
            doc.sections = bands
              .filter(b => b.frames.length || b.saved)
              .map(({ id, name, frames }) => ({ id, name, frames }));
            writeBoard(doc);
            return send({ ok: true, section: into.id, index, sections: listSections(pages) });
          }

          if (route === '/frame/rename' && req.method === 'POST') {
            const { page, title } = await body();
            const found = findFrame(page);
            if (!found) return send({ error: noFrame(page) }, 404);
            const done = renameFrame(found.id, title);
            if (!done.error) boardChanged();
            return send(done, done.error ? 400 : 200);
          }

          // Renaming a whole board in one call.
          //
          // One at a time is a rename and then a reload and then the next id, and a frame's
          // id changes when it is renamed, so a list read before the first call is wrong by
          // the second. Here the ids are resolved as it goes and every result is returned,
          // so a run that half worked says which half.
          //
          // Each item is { page, title }. `page` is a frame id, or its file name, or the
          // title it has now, because those are the three things somebody has in hand.
          if (route === '/frames/rename' && req.method === 'POST') {
            const asked = await body();
            const list = Array.isArray(asked.frames) ? asked.frames : [];
            if (!list.length) return send({ error: 'nothing to rename' }, 400);
            const done = [];
            for (const item of list) {
              const want = String(item.page || item.id || '').trim();
              const found = findFrame(want);
              if (!found) { done.push({ page: want, error: noFrame(want) }); continue; }
              const out = renameFrame(found.id, item.title);
              // The next name in the list is looked up in the board as it is now.
              boardChanged();
              done.push({ page: want, ...out });
            }
            const bad = done.filter(d => d.error).length;
            return send({ ok: bad === 0, renamed: done.length - bad, failed: bad, frames: done });
          }

          if (route === '/export' && req.method === 'POST') {
            const asked = await body();
            const found = findFrame(asked.page);
            if (!found) return send({ error: noFrame(asked.page) }, 404);
            if (!found.url) return send({ error: 'this frame is drawn by the canvas and has no page to shoot' }, 400);
            // A live route is already an absolute URL on its own dev server; a page this
            // server serves is shot through the address the board itself is talking to.
            const url = found.url.startsWith('http')
              ? found.url
              : `http://${req.headers.host || 'localhost:' + servePort}${found.url}`;
            try {
              const made = await shoot({
                url,
                width: found.frame.width,
                height: found.frame.height,
                // `look` is an agent checking its own work: into the cache, which empties itself,
                // and not onto somebody's Desktop once for every time it looked.
                dir: asked.look ? path.join(cacheRoot(studioRoot), 'shots') : exportsDir(),
                name: slug(found.title),
                format: asked.format,
                scale: asked.scale,
                quality: asked.quality,
                background: asked.background,
                whole: asked.whole
              });
              return send({ ok: true, ...made });
            } catch (err) {
              // A page that is not drawn is refused rather than failed: the export did what
              // it should, which is not to write a picture of an error.
              return send({ error: err.message }, /^Not exported/.test(err.message) ? 422 : 500);
            }
          }

          // A whole section at once: its screens in the board's order, as one PDF, one
          // picture of the section, or a folder with a picture of each.
          if (route === '/export/section' && req.method === 'POST') {
            const asked = await body();
            const pages = listPages();
            const band = listSections(pages).find(b => b.id === asked.section);
            if (!band) return send({ error: 'no such section' }, 404);
            const host = `http://${req.headers.host || 'localhost:' + servePort}`;
            const frames = band.frames
              .map(id => pages.find(p => p.id === id))
              .filter(p => p && p.url)
              .map(p => ({
                url: p.url.startsWith('http') ? p.url : host + p.url,
                // The frame's own size, the same as exporting one frame: a board page
                // draws its device itself, and shot at the bare screen size it was cut off.
                width: p.frame.width,
                height: p.frame.height,
                title: p.title
              }));
            try {
              const made = await shootSection({
                frames,
                dir: exportsDir(),
                name: slug(band.name) || 'section',
                kind: asked.kind,
                format: asked.format,
                scale: asked.scale,
                background: asked.background,
                dark: asked.dark !== false
              });
              return send({ ok: true, ...made });
            } catch (err) {
              return send({ error: err.message }, /^Not exported/.test(err.message) ? 422 : 500);
            }
          }

          if (route === '/export/can') {
            return send({ browser: findBrowser() });
          }

          if (route === '/page/new' && req.method === 'POST') {
            const { title } = await body();
            if (!title) return send({ error: 'a title is needed' }, 400);
            const id = slug(title);
            const file = pagesDir(id + '.json');
            if (!fs.existsSync(file)) { writeJson(file, emptyPage(title)); boardChanged(); }
            return send({ ok: true, id });
          }

          // How big a frame is, and which band it sits in, belong to the board file in
          // the repo, not to this machine: open it anywhere and it is the same board.
          if (route === '/positions' && req.method === 'PUT') {
            const incoming = await body();
            const doc = readBoard();
            for (const [id, patch] of Object.entries(incoming.frames || {})) {
              const keep = { ...(doc.frames[id] || {}) };
              if (typeof patch.width === 'number') keep.width = patch.width;
              if (typeof patch.height === 'number') keep.height = patch.height;
              // Whether this frame is as tall as what is in it. Kept, because it is a
              // standing choice: the height beside it is only the last measurement.
              if (typeof patch.fit === 'boolean') {
                if (patch.fit) keep.fit = true;
                else delete keep.fit;
              }
              // Which device this frame is shown on, when it is not the one its page was
              // written for. Empty puts it back to the page's own.
              if (typeof patch.device === 'string') {
                if (patch.device && patch.device !== 'own') keep.device = patch.device;
                else delete keep.device;
              }
              // Whether the device is drawn round this frame. On is the default, so only
              // off is written down; a board made before this one reads as every frame on.
              if (typeof patch.bezel === 'boolean') {
                if (patch.bezel) delete keep.bezel;
                else keep.bezel = false;
              }
              doc.frames[id] = keep;
            }
            writeBoard(doc);
            // Remembered, so the watcher knows this change for the board's own and does
            // not hand it back as a reason to measure the frame again.
            ownSave = textOf(boardPath());
            return send({ ok: true });
          }

          // The board's own modes, kept in the board file so they are the same for everyone
          // who opens it: how the sections sit (`arrange`), whether every change is
          // committed (`history`), and whether this board wants the project's HTML files
          // (`scanHtml`, the answer to the question the board asks once).
          if ((route === '/settings' || route === '/arrange') && req.method === 'PUT') {
            const asked = await body();
            const doc = readBoard();
            if ('arrange' in asked) doc.arrange = asked.arrange === 'down' ? 'down' : 'across';
            if ('history' in asked) {
              const mode = keepMode.modeOf(asked.history);
              // `on` is what the switch before this one sent, and it means the default.
              if (!mode && asked.history !== 'on') return send({ error: `history is one of: ${keepMode.MODES.join(', ')}` }, 400);
              if (mode) doc.history = mode; else delete doc.history;
            }
            if ('scanHtml' in asked) doc.scanHtml = !!asked.scanHtml;
            writeBoard(doc);
            ownSave = textOf(boardPath());
            if ('history' in asked) {
              const mode = gitMode();
              const put = keepMode.hideFromGit(boardPath(), studioRoot, mode === 'private');
              hidden = mode === 'private' ? put : null;
              await history.setSaving(mode === 'push' || mode === 'local', offWhy(), mode === 'push');
            }
            return send({ ok: true, arrange: doc.arrange, history: gitMode(), scanHtml: doc.scanHtml });
          }

          if (route === '/sections') {
            const pages = listPages();
            if (req.method === 'GET') return send({ sections: listSections(pages) });
            if (req.method === 'PUT') {
              const incoming = await body();
              if (!Array.isArray(incoming.sections)) return send({ error: 'sections must be a list' }, 400);
              const doc = readBoard();
              // Never write away a board's sections.
              //
              // How the board is split is a decision somebody made, and the list of
              // frames in each one is where those frames live. An empty list arriving
              // while the board still has frames is not somebody deleting every section,
              // it is a render that had not finished, and it costs a board its Web and
              // App the moment it is written. Taking them all away is done by removing
              // them one at a time, which goes through the same route with the rest
              // still in it.
              if (!incoming.sections.length && (doc.sections || []).length && listPages().length) {
                return send({ ok: true, kept: true });
              }
              const seen = new Set();
              doc.sections = incoming.sections.map((band, i) => {
                let id = String(band.id || slug(band.name || 'section')) || 'section';
                while (seen.has(id)) id += '-' + (i + 1);
                seen.add(id);
                return {
                  id,
                  name: String(band.name || 'Section').slice(0, 60),
                  frames: (band.frames || []).map(String)
                };
              });
              writeBoard(doc);
              return send({ ok: true, sections: listSections(pages) });
            }
          }

          if (route === '/board') {
            if (req.method === 'GET') return send(readBoard());
            if (req.method === 'PUT') {
              const incoming = await body();
              const doc = readBoard();
              for (const key of ['name', 'note', 'frame', 'live']) {
                if (key in incoming) doc[key] = incoming[key];
              }
              writeBoard(doc);
              return send({ ok: true });
            }
          }

          // A reference, thrown away the same way a frame is. The file goes to
          // .designbook/.trash and its note goes with it, so nothing is destroyed by a
          // right click on a thumbnail.
          if (route === '/ref/delete' && req.method === 'POST') {
            const { name } = await body();
            const safe = path.basename(name || '');
            if (!safe) return send({ error: 'which reference?' }, 400);
            const from = dir('refs', safe);
            if (!fs.existsSync(from)) return send({ error: 'no such reference' }, 404);
            const stamp = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${safe}`;
            fs.mkdirSync(dir('.trash'), { recursive: true });
            try { fs.renameSync(from, dir('.trash', stamp)); }
            catch (err) { return send({ error: err.message }, 500); }
            const file = dir('refs.json');
            const doc = readJson(file, { items: {} });
            if (doc.items && doc.items[safe]) { delete doc.items[safe]; writeJson(file, doc); }
            return send({ ok: true, trashed: `.trash/${stamp}` });
          }

          if (route === '/refs') {
            if (req.method === 'GET') return send({ refs: listRefs() });
            if (req.method === 'PUT') {
              const incoming = await body();
              const file = dir('refs.json');
              const doc = readJson(file, { items: {} });
              doc.items = doc.items || {};
              for (const [name, patch] of Object.entries(incoming.items || {})) {
                doc.items[name] = { ...(doc.items[name] || {}), ...patch };
              }
              writeJson(file, doc);
              return send({ ok: true });
            }
          }

          // Anything dropped on the moodboard becomes a file in this repo's studio/refs/.
          if (route === '/upload' && req.method === 'POST') {
            const name = path.basename(q.get('name') || '');
            if (!name) return send({ error: 'a name is needed' }, 400);
            fs.mkdirSync(dir('refs'), { recursive: true });
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            let target = dir('refs', name);
            if (fs.existsSync(target)) {
              const ext = path.extname(name);
              const stem = name.slice(0, name.length - ext.length);
              let n = 2;
              while (fs.existsSync(dir('refs', `${stem}-${n}${ext}`))) n++;
              target = dir('refs', `${stem}-${n}${ext}`);
            }
            fs.writeFileSync(target, Buffer.concat(chunks));
            return send({ ok: true, name: path.basename(target) });
          }

          if (route === '/brief') {
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(brief(q.get('page') || ''));
          }

          next();
        })().catch(err => send({ error: err.message }, 500));
      });

      // Anything under one folder, served as it is.
      const serveFrom = (base) => (req, res, next) => {
        let rel;
        try { rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
        catch (_) { return next(); }
        const target = path.resolve(base, '.' + rel);
        const withSep = base.endsWith(path.sep) ? base : base + path.sep;
        if (!target.startsWith(withSep)) { res.statusCode = 403; return res.end('outside the folder'); }
        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) return next();
        const types = {
          '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
          '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
          '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
          '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
          '.pdf': 'application/pdf', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
        };
        res.writeHead(200, {
          'Content-Type': types[path.extname(target).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        });
        res.end(fs.readFileSync(target));
      };

      // A screen the repo already had is served from where it is, so its own relative
      // stylesheets and images keep working without being copied anywhere.
      server.middlewares.use('/@repo', serveFrom(repoRoot));
      // And from the project the board is about, when that is somewhere else: a board kept
      // in a shared design folder names its app with `project`, and the setup pass lists
      // that app's pictures by their place in it. Without this every one of them was a
      // broken tile on the moodboard.
      server.middlewares.use('/@repo', (req, res, next) => {
        const project = projectRoot();
        return project && project !== repoRoot ? serveFrom(project)(req, res, next) : next();
      });

      // The browser kept alive for measuring goes when this server does.
      server.httpServer && server.httpServer.on('close', () => { stopMeasuring(); });

      // The board folder's own files.
      // A page written in components, served from the board's own address so that choosing
      // something inside it is reading this document rather than asking a browser to draw the
      // page again somewhere else. See astro.js for why that matters.
      server.middlewares.use(ASTRO_ROUTE, async (req, res, next) => {
        let rel;
        try { rel = new URL(req.url, 'http://localhost').pathname; } catch (_) { return next(); }
        // The path here has already had the route taken off it, which is the address Astro
        // knows the page by.
        let query = '';
        try { query = new URL(req.url, 'http://localhost').search; } catch (_) {}
        const made = await astro.page(rel, { query });
        res.writeHead(made.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(made.html);
      });

      server.middlewares.use('/@studio', async (req, res, next) => {
        let rel;
        try { rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
        catch (_) { return next(); }
        const target = path.resolve(studioRoot, '.' + rel);
        const withSep = studioRoot.endsWith(path.sep) ? studioRoot : studioRoot + path.sep;
        if (!target.startsWith(withSep)) { res.statusCode = 403; return res.end('outside the studio folder'); }
        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) return next();

        // A page of the board's own goes through Vite before it is served, which is what
        // lets it import one of the repo's components by path: Vite compiles the tsx, jsx
        // or ts it finds there on the way through, and reloads the frame when it is saved.
        // Without this a page could only ever hold plain markup.
        if (target.endsWith('.html')) {
          try {
            const raw = fs.readFileSync(target, 'utf8');
            let html = await server.transformIndexHtml(req.originalUrl || req.url, raw);
            // A frame is a picture of a screen, and a screen has no scrollbar down its side.
            // A page of the board that is as wide as its frame gets one anyway the moment it
            // is a pixel taller, and the bar takes its own width out of the page, which then
            // scrolls sideways as well. So the bars are taken away, last in the head so a
            // page's own rule cannot put them back; the page still scrolls.
            if (rel.startsWith('/pages/')) {
              const bars = '<style data-designbook>html{scrollbar-width:none!important}html::-webkit-scrollbar,body::-webkit-scrollbar{width:0!important;height:0!important}</style>';
              html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, bars + '</head>') : bars + html;
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(html);
          } catch (err) {
            server.config.logger.warn('[studio] could not transform ' + rel + ': ' + err.message);
          }
        }

        const types = {
          '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
          '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
          '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
          '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
          '.pdf': 'application/pdf', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
        };
        res.writeHead(200, {
          'Content-Type': types[path.extname(target).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        });
        res.end(fs.readFileSync(target));
      });
    }
  };
}
