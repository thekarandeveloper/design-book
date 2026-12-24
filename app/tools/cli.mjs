#!/usr/bin/env node
// Design Book without VS Code.
//
// Making a board used to need the editor: designbook.setUp opens a webview, and with no
// webview there was no setup pass, no board file, no server and so no .port, which means no
// check and no export either. An agent working in a terminal had to write a board file by
// hand and guess at the rest. This does the same three things the extension does, with
// nothing installed beyond what the board server already needs:
//
//   node app/tools/cli.mjs setup  <repo folder> [--name X]
//   node app/tools/cli.mjs serve  <board file> [--port N] [--detach]
//   node app/tools/cli.mjs status <board folder>
//
// `setup` runs the same pass the board's Setup button runs (runSetup) and writes the
// board file. `serve` starts the board server headless, with the environment the extension
// starts it with, and prints the port it answers on. `status` says whether the board's
// .port answers. The rules file and the index are written by the server once it is up,
// exactly as they are when the extension starts it.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSetup } from './setup.js';
import { experimentState } from './preview-route.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const BOOK = '.designbook';

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const fail = (message, code = 1) => { console.error(message); process.exit(code); };

function parse(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split('=');
      if (inline !== undefined) flags[key] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = true;
    } else args.push(a);
  }
  return { args, flags };
}

// The board files in a folder: files ending in .designbook, never the folder of that name.
const boardsIn = folder => {
  try { return fs.readdirSync(folder).filter(f => f.endsWith(BOOK) && isFile(path.join(folder, f))).sort(); }
  catch (_) { return []; }
};

// ── setup ─────────────────────────────────────────────────────────────────

async function setup(folder, flags) {
  if (!folder) fail('usage: cli.mjs setup <repo folder> [--name X]');
  const repoRoot = path.resolve(folder);
  if (!isDir(repoRoot)) fail(`no such folder: ${repoRoot}`);
  const studioRoot = path.join(repoRoot, BOOK);
  if (fs.existsSync(studioRoot) && !isDir(studioRoot)) fail(`${studioRoot} is a file, not a board folder`);

  // Which board. A name says which one, and makes it if it is not there yet: that is how
  // a second board goes beside a first. With no name the folder's own board is set up
  // again, or one is made under the folder's name, which is what the extension does.
  const defaultName = path.basename(repoRoot).replace(/^\d+-/, '');
  const name = typeof flags.name === 'string' && flags.name.trim() ? flags.name.trim() : '';
  if (/[\\/:]/.test(name)) fail('a board name is a file name, so no slashes');
  const existing = boardsIn(repoRoot);
  const boardFile = name
    ? path.join(repoRoot, name + BOOK)
    : path.join(repoRoot, existing[0] || defaultName + BOOK);

  // The same folder the extension's setup starts from, which is an empty one: the pass
  // writes everything a board needs into it.
  fs.mkdirSync(studioRoot, { recursive: true });

  const doc = readJson(boardFile) || {};
  const summary = await runSetup({
    repoRoot,
    studioRoot,
    boardFile,
    name: name || doc.name || defaultName,
    canCompile: file => canCompile(file, doc, studioRoot),
    html: doc.scanHtml !== false,
    say: progress
  });
  process.stdout.write('\n');
  console.log(JSON.stringify({ ok: true, ...summary }, null, 2));
  console.log(`\nboard: ${boardFile}\nnext: node ${path.relative(process.cwd(), fileURLToPath(import.meta.url))} serve ${JSON.stringify(boardFile)}`);
}

// One line per step, rewritten in place on a terminal and printed whole into a pipe, so
// a log of it reads as the steps rather than as a thousand counter updates.
let lastLine = '';
function progress({ step, steps, message, found }) {
  const line = `[${step}/${steps}] ${message}${found ? `: ${found}` : ''}`;
  if (process.stdout.isTTY) {
    process.stdout.write('\r\x1b[K' + line.slice(0, (process.stdout.columns || 100) - 1));
  } else if (message !== lastLine) {
    console.log(line);
  }
  lastLine = message;
}

// What the board server answers for the same question (studio-plugin.js canCompile): a
// screen is only made from a component when the project itself can compile the page.
function canCompile(file, doc, studioRoot) {
  const live = doc && doc.live;
  if (!live || !live.command) return 'no dev server in this repo to compile it';
  const cwd = path.resolve(studioRoot, live.cwd || '..');
  if (!experimentState(cwd).enabled) {
    return "the project does not serve the board's pages yet: turn previews on, then run Setup again";
  }
  const ext = path.extname(file);
  const need = ext === '.vue' ? 'vue' : ext === '.svelte' ? 'svelte' : 'react';
  const pkg = readJson(path.join(cwd, 'package.json')) || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  if (!deps[`@astrojs/${need}`]) return `this project has no @astrojs/${need} to compile ${ext} with`;
  return '';
}

// ── status ────────────────────────────────────────────────────────────────

// Whatever is given, the board folder it means: the folder itself, a repo with one in
// it, or a board file beside one.
function studioRootOf(given) {
  const at = path.resolve(given);
  if (isFile(at)) {
    const doc = readJson(at) || {};
    return path.join(path.dirname(at), typeof doc.resources === 'string' && doc.resources ? doc.resources : BOOK);
  }
  if (path.basename(at) === BOOK && isDir(at)) return at;
  if (isDir(path.join(at, BOOK))) return path.join(at, BOOK);
  return at;
}

// `localhost`, not 127.0.0.1: Vite binds the name, which on a Mac resolves to ::1.
function alive(port, timeout = 3000) {
  return new Promise(resolve => {
    const req = http.request({ host: 'localhost', port, path: '/__api/studio', timeout }, res => {
      res.resume();
      resolve(res.statusCode < 400);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

const portIn = studioRoot => Number(String(fs.readFileSync(path.join(studioRoot, '.port'), 'utf8')).trim()) || 0;

async function status(given) {
  if (!given) fail('usage: cli.mjs status <board folder>');
  const studioRoot = studioRootOf(given);
  let port = 0;
  try { port = portIn(studioRoot); } catch (_) {
    console.log(`not running: no .port in ${studioRoot}`);
    process.exit(1);
  }
  if (await alive(port)) {
    console.log(`running on ${port}: http://localhost:${port}/`);
    process.exit(0);
  }
  console.log(`not running: .port says ${port} and nothing answers there`);
  process.exit(1);
}

// ── serve ─────────────────────────────────────────────────────────────────

async function serve(given, flags) {
  if (!given) fail('usage: cli.mjs serve <board file> [--port N] [--detach]');
  const boardFile = path.resolve(given);
  if (!isFile(boardFile)) fail(`no such board file: ${boardFile}. Make one with: cli.mjs setup <repo folder>`);
  const repoRoot = path.dirname(boardFile);
  const studioRoot = studioRootOf(boardFile);
  if (!isDir(studioRoot)) fail(`the board has no folder at ${studioRoot}. Run setup first.`);

  // A board that is already being served is attached to rather than started twice: two
  // servers over one folder fight over its .port and its rules file.
  try {
    const port = portIn(studioRoot);
    if (port && await alive(port)) {
      console.log(`already running on ${port}: http://localhost:${port}/`);
      console.log(`port ${port}`);
      return;
    }
  } catch (_) {}

  const vite = path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!isFile(vite)) fail(`vite is missing at ${vite}. Run npm install in ${appDir}.`);

  const wanted = Number(flags.port) || Number(process.env.STUDIO_PORT) || 5273;
  // The same environment src/server.js starts the server with. History is off unless it
  // is asked for: a board run from a terminal is usually an agent's, and a board that
  // commits and pushes onto whatever branch the repo is on is the fault that started this.
  const env = {
    ...process.env,
    STUDIO_ROOT: studioRoot,
    REPO_ROOT: repoRoot,
    CANVAS_FILE: boardFile,
    STUDIO_PORT: String(wanted),
    STUDIO_HISTORY: process.env.STUDIO_HISTORY || (flags.history ? 'on' : 'off'),
    STUDIO_PUSH: process.env.STUDIO_PUSH || 'off'
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const detach = !!flags.detach;
  const log = path.join(os.tmpdir(), `designbook-${path.basename(boardFile, BOOK).replace(/[^\w.-]+/g, '-')}.log`);
  const out = detach ? fs.openSync(log, 'a') : 'pipe';
  const proc = spawn(process.execPath, [vite], {
    cwd: appDir,
    env,
    detached: detach,
    stdio: ['ignore', out, out]
  });

  // The board's port is the one that answers the board's own API, not the first one
  // printed: the project's dev server prints its own address into the same output, often
  // first. Vite also moves on when the port is taken, so the .port file the server writes
  // is read as well as the output.
  const candidates = new Set();
  if (!detach) {
    const onData = chunk => {
      const text = String(chunk);
      process.stderr.write(text);
      for (const m of text.matchAll(/localhost:(\d+)/g)) candidates.add(Number(m[1]));
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
  }
  let exited = false;
  proc.on('exit', code => {
    exited = true;
    if (!detach) process.exit(code || 0);
  });

  const until = Date.now() + 60000;
  let port = 0;
  while (!port && !exited && Date.now() < until) {
    await new Promise(r => setTimeout(r, 500));
    const tried = new Set(candidates);
    try { tried.add(portIn(studioRoot)); } catch (_) {}
    for (const p of tried) {
      if (p && await alive(p, 1500)) { port = p; break; }
    }
  }
  if (!port) {
    try { proc.kill(); } catch (_) {}
    const said = detach ? String(fs.readFileSync(log, 'utf8')).split('\n').find(l => /error/i.test(l) && !/^error when starting/.test(l)) : '';
    fail(`the board server ${exited ? 'stopped before it answered' : 'did not answer in 60s'}${said ? `: ${said.trim()}` : ''}${detach ? `\nits log is ${log}` : ''}`);
  }

  console.log(`port ${port}`);
  console.log(`board: http://localhost:${port}/   stop: ${detach ? `kill ${proc.pid}` : 'Ctrl-C'}`);
  if (detach) {
    console.log(`log: ${log}`);
    proc.unref();
    process.exit(0);
  }
  // In the foreground the server lives as long as this does.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => { try { proc.kill('SIGTERM'); } catch (_) {} });
  }
}

// ── main ──────────────────────────────────────────────────────────────────

const { args, flags } = parse(process.argv.slice(2));
const [command, target] = args;
const usage = `Design Book, from a terminal.

  node app/tools/cli.mjs setup  <repo folder> [--name X]     set a repo up as a board
  node app/tools/cli.mjs serve  <board file> [--port N] [--detach] [--history]
                                                             start its server, print the port
  node app/tools/cli.mjs status <board folder>               whether its .port answers`;

if (command === 'setup') await setup(target, flags);
else if (command === 'serve') await serve(target, flags);
else if (command === 'status') await status(target);
else { console.log(usage); process.exit(command && command !== 'help' && !flags.help ? 1 : 0); }
