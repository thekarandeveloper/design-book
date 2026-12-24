// The board server: one per board, and a small HTTP client for talking to it.

const vscode = require('vscode');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { modeOf, stricter } = require('../app/tools/keepmode.cjs');
const state = require('./state');
const { isDir } = require('./boards');

const log = (line) => state.log && state.log.appendLine(line);
const servers = state.servers;

// Finding node, and a PATH that works.
//
// An editor launched from the Dock inherits a bare PATH, so `npm` is not on it even
// though every terminal has it. The board then never starts and there is nothing on
// screen to say why. So the binary is looked for where it actually lives, and the PATH
// handed to anything we spawn is widened to match a login shell.
const EXTRA_PATHS = [
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
  path.join(os.homedir(), '.local/bin'),
  path.join(os.homedir(), '.volta/bin'),
  path.join(os.homedir(), '.bun/bin')
];

function widePath() {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  const merged = [...new Set([...current, ...EXTRA_PATHS])];
  return merged.join(':');
}

// Node is the editor's own binary, asked to run as node. There is nothing to look for:
// a machine that is running this extension is already running node, so a PATH without it,
// a version manager, or a Homebrew that moved cannot keep the board from starting.
const NODE = process.execPath;

function nodeEnv(extra) {
  return { ...process.env, ELECTRON_RUN_AS_NODE: '1', PATH: widePath(), ...extra };
}

// npm, on the other hand, is a shell script, and node cannot read one. What is wanted is
// the JS file behind it, which is where the `npm` on the PATH really points.
let cachedNpm = '';
function findNpm() {
  if (cachedNpm && fs.existsSync(cachedNpm)) return cachedNpm;
  for (const dir of widePath().split(':')) {
    let real = '';
    try { real = fs.realpathSync(path.join(dir, 'npm')); } catch (_) { continue; }
    const cli = real.endsWith('.js')
      ? real
      : path.join(path.dirname(real), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fs.existsSync(cli)) { cachedNpm = cli; return cli; }
  }
  return '';
}

// A new version deletes the folder the old one ran from, and a window that was open at
// the time still points there. Spawning in a folder that is gone fails as ENOENT naming
// node, the one thing that is not missing, so the real reason is said instead.
function appGone(appDir) {
  return isDir(appDir)
    ? ''
    : 'Design Book was updated while this window was open. Reload the window (Cmd+Shift+P, '
      + '"Developer: Reload Window") and open the board again.';
}

// ── the server ────────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

function request(port, route, { method = 'GET', body, raw, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    // `localhost`, not 127.0.0.1: Vite binds the name, which resolves to ::1 on this
    // machine. Asking for the address answered nothing, so every open believed the
    // server was down and started another one.
    const req = http.request({
      host: 'localhost', port, path: route, method, timeout,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}
    }, res => {
      let text = '';
      res.on('data', c => (text += c));
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`${method} ${route}: ${res.statusCode}`));
        if (raw) return resolve(text);
        try { resolve(text ? JSON.parse(text) : {}); } catch (_) { resolve(text); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Is the board server on this port still answering? Asked of a server that may be busy
// compiling, so each try is short and a miss is tried again before it counts. One slow
// answer to a 15 second request used to read as a dead server, and a second server was
// started beside the first. `/live` is asked rather than `/studio` because it reads
// nothing from disk.
async function alive(port, { tries = 3, wait = 300, timeout = 1500 } = {}) {
  if (!port) return false;
  for (let i = 0; i < tries; i++) {
    try { await request(port, '/__api/live', { timeout }); return true; } catch (_) {}
    if (i < tries - 1) await sleep(wait);
  }
  return false;
}

// Which board a port is serving, or null. By the time a port is asked about it can be
// anything: the project's own dev server, another board, or this board's server started
// by another window. Only a board answers `/studio`, and its `root` says which one.
async function boardOn(port, timeout = 3000) {
  if (!port) return null;
  try {
    const studio = await request(port, '/__api/studio', { timeout });
    return studio && typeof studio === 'object' && typeof studio.root === 'string' ? studio : null;
  } catch (_) { return null; }
}

const real = p => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };
const sameRoot = (studio, canvas) => !!studio && real(studio.root) === real(canvas.root);

// The same folder and, once the board file exists, the same file: two boards can sit
// beside one `.designbook` folder, and each has a server of its own.
const serves = (studio, canvas) => sameRoot(studio, canvas)
  && (!studio.board || !fs.existsSync(canvas.file) || real(studio.board) === real(canvas.file));

const running = proc => !!proc && proc.exitCode === null && proc.signalCode === null;

// The command line of whatever listens on a port, or '' when it cannot be told. Used to
// make sure a server found through `.port` runs from this copy of Design Book.
function runsFrom(port) {
  const run = (cmd, args) => new Promise(resolve => {
    execFile(cmd, args, { timeout: 2000 }, (err, out) => resolve(err ? '' : String(out).trim()));
  });
  return run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).then(pids => {
    const pid = Number(pids.split('\n')[0]);
    if (!pid) return { pid: 0, command: '' };
    return run('ps', ['-o', 'command=', '-p', String(pid)]).then(command => ({ pid, command }));
  });
}

// A server for this board that is already running, started by another window or by this
// one before a reload. Its address is in `.designbook/.port`. Reusing it is the difference
// between one server per board and one per window, and two servers commit the same files
// twice. A `.port` that answers nothing, or answers for another board, is what a server
// that crashed leaves behind, and is ignored: trusting it is what left a board on its
// loading screen with nothing listening.
async function adoptable(canvas, appDir) {
  let port = 0;
  try { port = Number(fs.readFileSync(path.join(canvas.root, '.port'), 'utf8').trim()); } catch (_) { return 0; }
  if (!port || !serves(await boardOn(port, 2000), canvas)) return 0;

  // One left running by a copy of Design Book that has since been updated away answers,
  // but reads its files from a folder that is gone, so its board comes up blank. That one
  // is stopped rather than reused. One from another copy that still exists is left alone.
  const { pid, command } = await runsFrom(port);
  if (!command || command.includes(appDir)) return port;
  const at = command.indexOf('/app/node_modules/vite/bin/vite.js');
  const start = at < 0 ? -1 : command.lastIndexOf(' /', at);
  const theirs = start < 0 ? '' : command.slice(start + 1, at + 4);
  if (theirs && !isDir(theirs) && pid) {
    log(`[design book] stopping a board server left by an older Design Book (${theirs} is gone)`);
    try { process.kill(pid); } catch (_) {}
  }
  return 0;
}

// Somewhere to listen. Counting up from how many servers were running collided as soon as
// one of them stopped: the next board was handed a port a live one still held. So a port
// is offered only when nothing answers on it and no board of this window is starting on
// it. Vite still moves on by itself if one is taken in between, and says so in its output.
function knock(host, port) {
  return new Promise(resolve => {
    const sock = net.connect({ host, port });
    const end = answer => { sock.destroy(); resolve(answer); };
    sock.setTimeout(400, () => end(false));
    sock.once('connect', () => end(true));
    sock.once('error', () => end(false));
  });
}

async function freePort(from) {
  const held = new Set([...servers.values()].flatMap(e => [e.wanted, e.port]).filter(Boolean));
  for (let port = from; port < from + 100; port++) {
    if (held.has(port)) continue;
    if (await knock('127.0.0.1', port) || await knock('::1', port)) continue;
    return port;
  }
  return 0;
}

// Both history settings, read for this board's own folder. Read with no scope, a folder's
// `.vscode/settings.json` in a multi-root workspace was never consulted, and a repo that
// had turned history off before its board was first opened was committed and pushed.
function historyFor(canvas) {
  const config = vscode.workspace.getConfiguration('designbook', vscode.Uri.file(canvas.file));
  // `history` is the one setting now. The two switches before it still count, so a repo that
  // turned commits off with one of them does not start committing on an update.
  let mode = modeOf(config.get('history', 'push')) || 'push';
  if (config.get('pushHistory', true) === false) mode = stricter(mode, 'local');
  if (config.get('saveHistory', true) === false) mode = stricter(mode, 'off');
  return { mode };
}

// The boards whose server runs with history settings that are no longer the ones in
// force. A server this window only borrowed is left to the window that started it.
function staleSettings() {
  const out = [];
  for (const entry of servers.values()) {
    if (!entry.env || entry.adopted || !entry.canvas) continue;
    const now = historyFor(entry.canvas);
    if (now.mode !== entry.env.mode) out.push(entry.canvas);
  }
  return out;
}

// A server that stops on its own after it was up, said to whoever is listening, which is
// the tab: it restarts it and points itself at the new address. The count is how many
// times that board's server has gone in the last minute, so a server that cannot stay up
// is not restarted forever.
const crashes = new Map();       // board -> when its server stopped on its own
const goneListeners = new Set();

function lost(canvas, counts = true) {
  const now = Date.now();
  const recent = (crashes.get(canvas.id) || []).filter(t => now - t < 60000);
  if (counts) recent.push(now);
  crashes.set(canvas.id, recent);
  for (const fn of goneListeners) {
    try { fn(canvas, recent.length); } catch (err) { log(`[design book] ${err.message}`); }
  }
}

function onServerGone(fn) {
  goneListeners.add(fn);
  return { dispose: () => goneListeners.delete(fn) };
}

// Asked for by hand, so the count starts again.
const forgive = id => crashes.delete(id);

// How many boards may have a server at once. Each one is a node process with a module
// graph, and a project's own dev server behind it, so they are not free. Past this, the
// one nobody is looking at goes.
const MOST = 4;

// How long a server is given to answer. Vite and Astro on a cold machine, with a project's
// own dev server starting behind them, took longer than the 45 seconds this used to be.
const WAIT = 90000;

// The port of a board's server, starting it if it is not running.
//
// Every caller asking while it starts gets the same start. A window reload restores the
// tab while the sidebar asks for the same board, and the second one used to be told 0,
// which put "did not start" on a server that was seconds from answering.
async function ensureServer(canvas, { progress } = {}) {
  if (!canvas) return 0;
  const appDir = path.join(state.extensionPath, 'app');

  // The folder this window runs from is gone: it was updated, moved or renamed while the
  // window was open. A server started before that is still listening, and answers, while
  // reading its files out of a folder that no longer exists, so the board that trusted it
  // came up blank and said nothing. It is not trusted, and the one thing that fixes it is
  // said out loud.
  const gone = appGone(appDir);
  if (gone) {
    vscode.window.showErrorMessage(gone);
    log(`[design book] ${gone}`);
    return 0;
  }

  const existing = servers.get(canvas.id);
  if (existing) {
    existing.used = Date.now();
    if (existing.starting) {
      if (progress) existing.listeners.add(progress);
      return existing.starting;
    }
    if (existing.port && await alive(existing.port)) return existing.port;
    // Someone else replaced it while that was being asked: theirs is the one.
    if (servers.get(canvas.id) !== existing) return ensureServer(canvas, { progress });
    // Ours, still running, just slow to answer: it is busy, not gone, and a second server
    // for the same board is never the answer.
    if (existing.port && !existing.adopted && running(existing.proc)) {
      log(`[design book] the server for ${canvas.name} is slow to answer; keeping it`);
      return existing.port;
    }
    stopServer(canvas.id);
  }
  return startServer(canvas, appDir, progress);
}

function startServer(canvas, appDir, progress) {
  retireIdle();
  const entry = {
    proc: null, port: 0, wanted: 0, starting: null, used: Date.now(), canvas,
    listeners: new Set(progress ? [progress] : []), stopped: false, adopted: false, env: null
  };
  // In the map before anything is awaited, so a second caller finds this start.
  servers.set(canvas.id, entry);
  const finish = port => {
    entry.starting = null;
    entry.listeners.clear();
    if (!port && servers.get(canvas.id) === entry) servers.delete(canvas.id);
    return port;
  };
  entry.starting = boot(canvas, appDir, entry).then(finish, err => {
    log(`[design book] ${err && err.message}`);
    return finish(0);
  });
  return entry.starting;
}

function say(entry, text) {
  for (const fn of entry.listeners) { try { fn(text); } catch (_) {} }
}

async function boot(canvas, appDir, entry) {
  if (!isDir(path.join(appDir, 'node_modules'))) {
    say(entry, 'Setting Design Book up, once. This takes a minute or two.');
    const done = await install(appDir);
    if (!done || entry.stopped) return 0;
  }

  const found = await adoptable(canvas, appDir);
  if (entry.stopped) return 0;
  if (found) {
    entry.adopted = true;
    entry.port = found;
    watchAdopted(canvas, entry);
    log(`[design book] ${canvas.name} already has a server on ${found}; using it`);
    return found;
  }

  const vite = path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const gone = appGone(appDir);
  if (gone || !fs.existsSync(vite)) {
    if (gone) vscode.window.showErrorMessage(gone);
    log(gone || `[design book] vite is missing at ${vite}. Run npm install in ${appDir}.`);
    if (!gone) state.log && state.log.show();
    return 0;
  }

  const port = await freePort(5273);
  if (entry.stopped) return 0;
  entry.wanted = port;
  entry.env = historyFor(canvas);
  log(`[design book] starting for ${canvas.folder} on ${port || 'any port'}`);
  log(`[design book] ${NODE} ${vite}`);

  return new Promise(resolve => {
    const proc = spawn(NODE, [vite], {
      cwd: appDir,
      env: nodeEnv({
        STUDIO_ROOT: canvas.root,
        REPO_ROOT: canvas.folder,
        // Which board, by its file. Two boards can sit beside one `.designbook` folder, and
        // without this the server took the first file in the folder: opening the second
        // board brought up the first one. Left out while the file does not exist yet, so a
        // repo being set up still gets the name the setup pass gives it.
        ...(fs.existsSync(canvas.file) ? { CANVAS_FILE: canvas.file } : {}),
        STUDIO_PORT: String(port || 5273),
        // Whether the board keeps its own history by committing as you draw, and whether
        // each commit is then pushed. Read here rather than in the board, because the
        // settings are the editor's and the board is a separate process that never sees
        // them. A change to either restarts the server, from extension.js.
        STUDIO_GIT: entry.env.mode
      })
    });
    entry.proc = proc;

    const began = Date.now();
    let settled = false;
    let timer = 0;
    const done = p => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.port = p;
      resolve(p);
    };

    // The board's address is the one the board answers on, not the first one printed.
    //
    // Everything this process starts writes to the same output, and the project's own dev
    // server is usually first: a board with a Next site behind it printed
    // "Local: http://localhost:3002" seconds before Vite printed its own line, so the tab
    // was pointed at the project's site instead of the board and the board never came up.
    //
    // So the port it was asked to use and every localhost port the output mentions are
    // candidates, and the one taken is the first that answers as this board. That also
    // covers the other half of it: printing an address and being able to answer on it are
    // not the same moment. It is asked until the whole wait is up, not for part of it.
    const candidates = port ? [port] : [];
    (async () => {
      while (!settled && Date.now() - began < WAIT) {
        for (const p of [...candidates]) {
          if (settled) return;
          if (sameRoot(await boardOn(p, 3000), canvas)) return done(p);
        }
        await sleep(500);
      }
    })();

    // What it is doing, for the tab that is waiting: the last line it printed, at most a
    // few times a second.
    let lastSaid = 0;
    const onData = chunk => {
      const text = String(chunk);
      // Streamed as it comes, without a line break of our own.
      if (state.log) state.log.append(text);
      for (const m of text.matchAll(/localhost:(\d+)/g)) {
        const p = Number(m[1]);
        if (p && !candidates.includes(p)) candidates.push(p);
      }
      if (settled || Date.now() - lastSaid < 250) return;
      const line = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim().split('\n').pop();
      if (line) { lastSaid = Date.now(); say(entry, line.trim().slice(0, 140)); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', err => {
      log(`[design book] the board server could not start: ${err.message}`);
      done(0);
    });
    proc.on('exit', (code, signal) => {
      log(`[design book] ${canvas.name} server exited with ${code === null ? signal : code}`);
      // Only its own entry: a restart has already put a new server in the map by the time
      // the old one finishes exiting, and deleting that left the board with no server and
      // the next open starting a third.
      const mine = servers.get(canvas.id) === entry;
      if (mine) servers.delete(canvas.id);
      const wasUp = settled && entry.port > 0;
      done(0);
      if (wasUp && mine && !entry.stopped) lost(canvas);
    });
    timer = setTimeout(() => {
      if (settled) return;
      log(`[design book] the board server did not answer after ${WAIT / 1000}s, so it was stopped. See the log above.`);
      // Stopped, so the next open starts clean instead of finding a server that is
      // running and has never answered.
      entry.stopped = true;
      try { proc.kill(); } catch (_) {}
      done(0);
    }, WAIT);
  });
}

// A server another window started sends this one no exit, so it is asked after now and
// then while it is in use. Two misses in a row and it is treated as gone, the same as one
// of ours exiting, except that it does not count towards giving up: its own window
// closing it is not a crash.
function watchAdopted(canvas, entry) {
  let misses = 0;
  let asking = false;
  entry.watch = setInterval(async () => {
    if (servers.get(canvas.id) !== entry || entry.stopped) return clearInterval(entry.watch);
    if (asking) return;
    asking = true;
    const up = await alive(entry.port, { tries: 1, timeout: 2000 });
    asking = false;
    if (up) { misses = 0; return; }
    if (++misses < 2) return;
    clearInterval(entry.watch);
    if (servers.get(canvas.id) !== entry || entry.stopped) return;
    log(`[design book] the server ${canvas.name} was borrowing on ${entry.port} has gone`);
    servers.delete(canvas.id);
    lost(canvas, false);
  }, 5000);
}

// A board whose tab has gone does not need a server, but a reload closes and reopens a
// tab in a second, so it is given a minute to come back before anything is stopped.
const GRACE = 60000;

function releaseServer(root) {
  const entry = servers.get(root);
  if (!entry) return;
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => {
    if (state.panels.has(root)) return;         // it came back
    if (servers.get(root) !== entry) return;    // already replaced
    log(`[design book] stopping the server for ${root}, nothing is looking at it`);
    stopServer(root);
  }, GRACE);
}

// Nothing is looking at it and something else wants to start: the oldest of those goes.
function retireIdle() {
  if (servers.size < MOST) return;
  const idle = [...servers.entries()]
    .filter(([root]) => !state.panels.has(root))
    .sort((a, b) => (a[1].used || 0) - (b[1].used || 0));
  while (servers.size >= MOST && idle.length) {
    const [root] = idle.shift();
    log(`[design book] ${MOST} servers is enough: stopping the one for ${root}`);
    stopServer(root);
  }
}

// The one thing a fresh install has to do for itself.
//
// What the board runs on is a few hundred megabytes of node packages, which is more than
// belongs in an extension, so it is fetched once on the machine that needs it. It happens
// in a progress bar rather than a terminal, because nothing is being asked of the person
// beyond waiting.
let installing = null;

function install(appDir) {
  if (installing) return installing;

  installing = vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Design Book: setting up, once',
      cancellable: false
    },
    async progress => {
      progress.report({ message: 'fetching what the board runs on' });
      const gone = appGone(appDir);
      if (gone) {
        vscode.window.showErrorMessage(gone);
        return false;
      }
      const npm = findNpm();
      if (!npm) {
        vscode.window.showErrorMessage(
          'Design Book needs npm to set itself up, and there is none on this machine. '
          + 'Install Node from nodejs.org, or with `brew install node`, then open the board again.'
        );
        return false;
      }

      log(`[design book] ${NODE} ${npm} install in ${appDir}`);
      const ok = await new Promise(resolve => {
        const proc = spawn(NODE, [npm, 'install', '--no-audit', '--no-fund'], {
          cwd: appDir,
          env: nodeEnv({ npm_config_yes: 'true' })
        });
        let tail = '';
        const onData = chunk => {
          const text = String(chunk);
          tail = (tail + text).slice(-400);
          if (state.log) state.log.append(text);
          const line = text.trim().split('\n').pop();
          if (line) progress.report({ message: line.slice(0, 60) });
        };
        proc.stdout.on('data', onData);
        proc.stderr.on('data', onData);
        proc.on('error', err => {
          log(`[design book] ${err.message}`);
          vscode.window.showErrorMessage(appGone(appDir) || `Design Book could not run npm: ${err.message}`);
          resolve(false);
        });
        proc.on('exit', code => {
          if (code !== 0) log(`[design book] npm install ended with ${code}:\n${tail}`);
          resolve(code === 0);
        });
      });

      if (!ok) {
        const show = await vscode.window.showErrorMessage(
          'Design Book could not set itself up. The log says what npm reported.', 'Show the log'
        );
        if (show && state.log) state.log.show();
      }
      return ok;
    }
  );

  installing.finally(() => { installing = null; });
  return installing;
}

function stopServer(root) {
  const entry = servers.get(root);
  if (!entry) return;
  // Marked first, so its exit is known to be asked for and is not taken for a crash.
  entry.stopped = true;
  clearTimeout(entry.idle);
  clearInterval(entry.watch);
  // A server another window started is that window's to stop: this one only forgets it.
  if (entry.proc && !entry.adopted) { try { entry.proc.kill(); } catch (_) {} }
  servers.delete(root);
}
function stopAll() { for (const root of [...servers.keys()]) stopServer(root); }

module.exports = {
  historyFor,
  widePath, request, alive, ensureServer, releaseServer, stopServer, stopAll,
  onServerGone, forgive, staleSettings
};
