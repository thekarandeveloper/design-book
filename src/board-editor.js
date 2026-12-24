// The board, as an editor tab.

const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const state = require('./state');

const VIEW_TYPE = 'designbook.board';
const {
  canvasForBoard, ensureBoardDoc, ensureBoardFile, ensureResources,
  forgetBoards, isFile, legacyBoardPath, migrateBoardFile
} = require('./boards');
const { ensureServer, releaseServer, stopServer, onServerGone, forgive } = require('./server');
const { ensureClaudeContext, askClaude } = require('./claude');
const { copyImage } = require('./clipboard');

const log = (line) => state.log && state.log.appendLine(line);
const panels = state.panels;
const pendingRoute = state.pendingRoute;
const tree = { refresh: () => state.hooks.refresh() };
const start = () => state.hooks.start();

// The editor's own theme, which the board follows. A webview inherits VS Code's colours,
// but the board is an iframe on its own origin and inherits nothing, so it is told.
function editorTheme() {
  const kind = vscode.window.activeColorTheme && vscode.window.activeColorTheme.kind;
  const light = [vscode.ColorThemeKind && vscode.ColorThemeKind.Light,
                 vscode.ColorThemeKind && vscode.ColorThemeKind.HighContrastLight];
  return light.includes(kind) ? 'light' : 'dark';
}

// Every open board, told at once.
function tellTheme() {
  const theme = editorTheme();
  for (const panel of state.panels.values()) {
    try { panel.webview.postMessage({ type: 'theme', theme }); } catch (_) {}
  }
}

// ── the board, as an editor tab ───────────────────────────────────────────
//
// The `.designbook` file is registered as a custom editor, so double-clicking it in the
// explorer opens the board, and VS Code does the rest: the tab has the file's name, it
// reopens with the window, and it can be dragged into a split beside the code it is
// about.
//
// The tab is one iframe over the board server. A webview cannot host a Vite app itself:
// its module graph, its HMR socket and its routing all need a real origin.

// Every tab showing one file, closed. Used when that file has just been renamed.
async function closeTabsFor(file) {
  const groups = (vscode.window.tabGroups && vscode.window.tabGroups.all) || [];
  for (const group of groups) {
    for (const tab of group.tabs || []) {
      const uri = tab.input && tab.input.uri;
      if (!uri || uri.fsPath !== file) continue;
      try { await vscode.window.tabGroups.close(tab); } catch (_) {}
    }
  }
}

class BoardEditor {
  async openCustomDocument(uri) {
    return { uri, dispose() {} };
  }

  // Nothing here edits the file as text. The board writes itself through the board
  // server, so VS Code never has a dirty buffer to reconcile with what is on disk.
  async resolveCustomEditor(document, panel) {
    // First, so that whatever goes wrong below can still put a page with a working button
    // in the tab. A tab whose setup threw was left on VS Code's own blank loading state.
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    try {
      await this.resolve(document, panel);
    } catch (err) {
      log(`[design book] the board could not open: ${err && err.stack || err}`);
      panel.webview.onDidReceiveMessage(msg => { if (msg && msg.type === 'log') state.log && state.log.show(); });
      setHtml(panel, failedHtml(path.basename(document.uri.fsPath),
        `It could not be opened: ${err && err.message}. Close the tab and open the file again.`, { restart: false }));
    }
  }

  async resolve(document, panel) {
    // A board from before this was called Design Book. Its file is renamed, and the
    // renamed file is opened instead: renaming under an open tab would leave that tab
    // pointing at nothing, so this one closes as the new one opens.
    const moved = migrateBoardFile(document.uri.fsPath);
    if (moved !== document.uri.fsPath) {
      ensureResources(canvasForBoard(moved));
      await closeTabsFor(document.uri.fsPath);
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(moved), VIEW_TYPE);
      return;
    }

    // Both halves, whichever is missing: the folder beside the file, and the board in
    // the file. Somebody can make an empty `.designbook` file, open it, and have a board.
    const canvas = canvasForBoard(document.uri.fsPath);
    ensureResources(canvas);
    ensureBoardDoc(canvas);
    // Written before anything else is tried, and written every time a board is opened,
    // so the repo this board sits in always tells an agent how to work on it, even if
    // nothing else here starts. Nor does it stop the board when it cannot be written: a
    // repo whose CLAUDE.md is read only still gets its board.
    try { ensureClaudeContext(canvas); } catch (err) { log(`[design book] CLAUDE.md: ${err.message}`); }

    panels.set(canvas.id, panel);
    panel.onDidDispose(() => {
      if (panels.get(canvas.id) === panel) panels.delete(canvas.id);
      releaseServer(canvas.id);
    });
    wirePanel(panel, canvas);

    const route = pendingRoute.get(canvas.id) || 'pages';
    pendingRoute.delete(canvas.id);
    const port = await connect(panel, canvas, route);
    if (!port) return;
    hideChrome(canvas);
    forgetBoards();
    tree.refresh();
  }
}

// ── keeping a tab on a live server ────────────────────────────────────────

const connecting = new WeakMap(); // panel -> which connect is the latest
const shownPort = new WeakMap();  // panel -> the port its board is loaded from

function setHtml(panel, html) {
  try { panel.webview.html = html; } catch (_) {}   // the tab closed meanwhile
}

// A tab pointed at its board's server, from whatever it shows now. Used on the way in,
// after the server stopped under an open tab, and by Restart. Each call supersedes the one
// before, so a slow start that finishes late cannot paint over a newer one, and a tab
// closed meanwhile is left alone.
async function connect(panel, canvas, route) {
  const seq = (connecting.get(panel) || 0) + 1;
  connecting.set(panel, seq);
  const current = () => connecting.get(panel) === seq && panels.get(canvas.id) === panel;
  shownPort.delete(panel);
  setHtml(panel, startingHtml(canvas.name));

  const port = await ensureServer(canvas, {
    progress: text => {
      if (!current()) return;
      try { panel.webview.postMessage({ type: 'progress', text }); } catch (_) {}
    }
  });
  if (!current()) return 0;
  if (!port) {
    setHtml(panel, failedHtml(canvas.name));
    state.log && state.log.show(true);
    return 0;
  }
  shownPort.set(panel, port);
  // The theme rides in the address so the board is never the wrong colour for a moment
  // on the way in.
  setHtml(panel, frameHtml(`http://localhost:${port}/?theme=${editorTheme()}#/${route || 'pages'}`, port));
  return port;
}

// Restart, asked for by hand: the server stopped and started again, and the tab moved to
// wherever the new one answers. Stopping it alone used to leave an open tab on an iframe
// whose server was gone, with nothing to say so.
async function restartBoard(canvas) {
  if (!canvas) return 0;
  forgive(canvas.id);
  stopServer(canvas.id);
  const panel = panels.get(canvas.id);
  const port = panel ? await connect(panel, canvas, 'pages') : await ensureServer(canvas);
  tree.refresh();
  return port;
}

// The server stopped by itself while its board was up. The tab would otherwise sit on a
// dead iframe forever, because the watch in the page only covers the first load. So it is
// started again once, and the tab follows it to its new port. A server that keeps
// stopping is not chased: after three times in a minute the tab says so and offers
// Restart.
onServerGone((canvas, recent) => {
  const panel = panels.get(canvas.id);
  if (!panel) { tree.refresh(); return; }
  if (recent >= 3) {
    log(`[design book] the server for ${canvas.name} stopped ${recent} times in a minute; not starting it again`);
    setHtml(panel, failedHtml(canvas.name,
      'The board server stopped three times in a minute, so it was not started again. The log says why.'));
    return;
  }
  log(`[design book] the server for ${canvas.name} stopped; starting it again`);
  vscode.window.setStatusBarMessage(`Design: the board server for ${canvas.name} stopped, starting it again.`, 5000);
  connect(panel, canvas, 'pages').then(port => { if (port) tree.refresh(); });
});

function wirePanel(panel, canvas) {
  // The sidebar follows the board in front.
  panel.onDidChangeViewState(() => { if (panel.active) state.hooks.boardActive(canvas); });
  if (panel.active) state.hooks.boardActive(canvas);
  panel.webview.onDidReceiveMessage(msg => {
    if (!msg || typeof msg !== 'object') return;
    // Everything the board says, the sidebar hears too: which frame is chosen, which
    // view is up, that it has loaded.
    state.hooks.fromBoard(canvas, msg);
    if (msg.type === 'log') state.log && state.log.show();
    // The Restart button on a page that says the server did not start.
    if (msg.type === 'restart') restartBoard(canvas);
    // The board went quiet, or Reload was pressed. The page reloads its iframe either way;
    // this makes sure there is a server behind it, and moves the tab if it is now on
    // another port. Ignored while a connect is already under way.
    if (msg.type === 'reconnect' && shownPort.has(panel)) {
      const was = shownPort.get(panel);
      ensureServer(canvas).then(port => {
        if (panels.get(canvas.id) !== panel || shownPort.get(panel) !== was) return;
        if (!port) setHtml(panel, failedHtml(canvas.name));
        else if (port !== was) connect(panel, canvas, 'pages');
      });
    }
    if (msg.type === 'changed') tree.refresh();
    // The setup pass has finished, so the repo has a board file now. The panel that ran
    // it goes, and the board comes back as what it is from here on: a file you opened.
    if (msg.type === 'setUpDone' && typeof msg.file === 'string') {
      const made = path.resolve(canvas.folder, msg.file);
      if (!made.startsWith(canvas.folder + path.sep) || !made.endsWith('.designbook')) return;
      forgetBoards();
      const board = canvasForBoard(made);
      ensureClaudeContext(board);
      tree.refresh();
      panel.dispose();
      openCanvas(board, 'pages');
    }
    // The arrow on a frame.
    if (msg.type === 'askClaude') askClaude(canvas, typeof msg.file === 'string' ? msg.file : '');
    // The board is in an iframe, where the clipboard is not always allowed. The editor's
    // own clipboard always is.
    if (msg.type === 'copy' && typeof msg.text === 'string') {
      vscode.env.clipboard.writeText(msg.text);
      vscode.window.setStatusBarMessage(`Design: ${msg.text} copied.`, 3000);
    }
    // A picture of an element, to paste into Claude. The editor's clipboard is text only,
    // so the picture goes on the system one. When that is not possible the file's path is
    // copied instead, which Claude can read as well.
    if (msg.type === 'copyImage' && typeof msg.file === 'string') {
      copyImage(msg.file, typeof msg.text === 'string' ? msg.text : '').then(ok => {
        if (ok) {
          vscode.window.setStatusBarMessage(msg.text ? 'Design: picture and words copied.' : 'Design: picture copied.', 3000);
        } else {
          vscode.env.clipboard.writeText(msg.file);
          vscode.window.setStatusBarMessage('Design: the picture could not be put on the clipboard, its path is copied instead.', 6000);
        }
      });
    }
    if (msg.type === 'say' && typeof msg.text === 'string') {
      vscode.window.setStatusBarMessage(`Design: ${msg.text}`, 5000);
    }
    if (msg.type === 'failed' && typeof msg.text === 'string') {
      vscode.window.showWarningMessage(msg.text, 'Show the log').then(go => { if (go) state.log && state.log.show(); });
    }
    // A frame exported as a picture: shown in Finder, where it is going to be used.
    if (msg.type === 'reveal' && typeof msg.file === 'string') {
      const target = path.resolve(canvas.root, msg.file);
      if (!target.startsWith(os.homedir() + path.sep) || !fs.existsSync(target)) return;
      // Shown in Finder, and Finder brought forward: an exported file is on its way
      // somewhere else, so the next thing you do is pick it up.
      Promise.resolve(vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(target)))
        .catch(() => {})
        .then(() => vscode.env.openExternal(vscode.Uri.file(path.dirname(target))));
      vscode.window.setStatusBarMessage(`Design: ${path.basename(target)} written.`, 4000);
    }
    // A tile on the board asking for a file: the board is in an iframe and has no
    // editor of its own, so opening it is the extension's job. Paths come relative to
    // the board folder, and a live project may sit outside the repo entirely, so both
    // are allowed and nothing above the home folder is.
    if (msg.type === 'openRepoFile' && typeof msg.file === 'string') {
      const target = path.resolve(canvas.root, msg.file);
      if (!target.startsWith(os.homedir() + path.sep)) return;
      // With a line, the cursor lands on the thing that was clicked.
      const line = Number(msg.line) > 0 ? Number(msg.line) - 1 : 0;
      const at = new vscode.Range(line, 0, line, 0);
      vscode.window.showTextDocument(vscode.Uri.file(target), {
        preview: true,
        selection: line ? at : undefined
      });
    }
  });
}

// The tab holds the board and nothing else.
//
// VS Code draws a breadcrumb over every editor, which on a board is a line of file path
// above the work. It is a window setting, not a per editor one, so it is only turned off
// where the whole window is one board: a folder with a board in it and no repo around it.
// A repo's settings are shared with whoever else works in it and are left alone.
function hideChrome(canvas) {
  const folder = (vscode.workspace.workspaceFolders || [])
    .find(f => f.uri.fsPath === canvas.folder);
  if (!folder) return;
  try { if (fs.statSync(path.join(canvas.folder, '.git')).isDirectory()) return; } catch (_) {}

  const config = vscode.workspace.getConfiguration('breadcrumbs', folder.uri);
  const set = config.inspect('enabled');
  if (set && set.workspaceFolderValue === false) return;
  config.update('enabled', false, vscode.ConfigurationTarget.WorkspaceFolder).then(
    () => log(`[design book] breadcrumbs turned off for ${path.basename(canvas.folder)}; the tab is the board alone`),
    () => {}
  );
}

async function openCanvas(canvas, route) {
  if (!canvas) {
    const go = await vscode.window.showWarningMessage('No board in this workspace yet.', 'Make one');
    if (go) start();
    return;
  }

  // Routing an open board keeps its state, which reopening its tab would lose.
  const panel = panels.get(canvas.id);
  if (panel) {
    panel.webview.postMessage({ type: 'route', route: '/' + (route || 'pages') });
    try { panel.reveal(vscode.ViewColumn.Active, false); } catch (_) {}
    return;
  }

  if (!isFile(canvas.file)) {
    const written = ensureBoardFile(canvas.folder, canvas.name);
    if (!written) return;
  }
  pendingRoute.set(canvas.id, route || 'pages');
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(canvas.file), VIEW_TYPE);
}

// A repo with no board yet.
//
// There is no file to open, so there is no document and no custom editor: the board comes
// up as a plain panel showing one Setup button. Nothing is written into the repo on the
// way in, which is the point. Pressing the button runs the setup pass on the board
// server, and when it has written the board file the panel hands over to the file's own
// tab.
async function openSetup(folder) {
  const canvas = canvasForBoard(legacyBoardPath(folder));

  const open = panels.get(canvas.id);
  if (open) {
    try { open.reveal(vscode.ViewColumn.Active, false); } catch (_) {}
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    VIEW_TYPE + '.setup',
    path.basename(folder).replace(/^\d+-/, ''),
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
  );
  panels.set(canvas.id, panel);
  panel.onDidDispose(() => {
    if (panels.get(canvas.id) === panel) panels.delete(canvas.id);
    releaseServer(canvas.id);
  });
  wirePanel(panel, canvas);

  const port = await connect(panel, canvas, 'pages');
  if (!port) return;
  log(`[design book] ${folder} has no board yet: Setup is on the board`);
}

const esc = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const shellHtml = (body, script = '') => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #141618; }
  .page { padding: 44px; color: #8b9299; font: 13px/1.7 -apple-system, system-ui, sans-serif; }
  b { color: #e6e8ea; font-weight: 600; }
  #line { display: block; margin-top: 6px; max-width: 720px; color: #5d646b; font: 12px/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; word-break: break-all; }
  button { margin: 14px 8px 0 0; padding: 6px 12px; border: 1px solid #2a2e33; border-radius: 6px; background: #22262a; color: #e6e8ea; font: inherit; cursor: pointer; }
  button.go { background: #2f6fed; border-color: #2f6fed; color: #fff; }
</style></head><body><div class="page">${body}</div>${script ? `<script>${script}</script>` : ''}</body></html>`;

// While the server starts: how long it has been, and the last thing it printed, so a slow
// start reads as a slow start and not as a tab that is stuck.
const startingHtml = name => shellHtml(
  `<b>${esc(name)}</b><br>Starting the board server... <span id="secs"></span><span id="line"></span>`,
  `const began = Date.now();
  const secs = document.getElementById('secs');
  const line = document.getElementById('line');
  setInterval(() => {
    const s = Math.round((Date.now() - began) / 1000);
    if (s >= 2) secs.textContent = s + 's';
  }, 1000);
  window.addEventListener('message', ev => {
    const m = ev.data;
    if (m && m.type === 'progress' && typeof m.text === 'string') line.textContent = m.text;
  });`
);

const failedHtml = (name, why = 'The board server did not start. The log says why.', { restart = true } = {}) => shellHtml(
  `<b>${esc(name)}</b><br>${esc(why)}<br>
  ${restart ? '<button class="go" id="restart">Restart the board server</button>' : ''}<button id="showLog">Show the server log</button>`,
  `const vscode = acquireVsCodeApi();
  const again = document.getElementById('restart');
  if (again) again.addEventListener('click', () => {
    again.disabled = true;
    vscode.postMessage({ type: 'restart' });
  });
  document.getElementById('showLog').addEventListener('click', () => vscode.postMessage({ type: 'log' }));`
);

function postToPanel(canvas, message) {
  const panel = canvas && panels.get(canvas.id);
  if (panel) panel.webview.postMessage(message);
}

function frameHtml(url, port) {
  const origin = `http://localhost:${port} http://127.0.0.1:${port}`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src ${origin};">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #141618; }
  iframe { position: relative; z-index: 1; display: block; width: 100%; height: 100%; border: 0; }
  /* Under the board, so a board that has not painted yet shows this rather than a bare
     panel. */
  #wait { position: absolute; inset: 0; display: grid; place-items: center; color: #8b9299; font: 13px/1.7 -apple-system, system-ui, sans-serif; }
  #fail { display: none; position: absolute; inset: 0; z-index: 2; background: #141618; padding: 40px; color: #8b9299; font: 13px/1.7 -apple-system, system-ui, sans-serif; }
  #fail button { margin: 12px 8px 0 0; padding: 6px 12px; border: 1px solid #2a2e33; border-radius: 6px; background: #22262a; color: #e6e8ea; font: inherit; cursor: pointer; }
  #fail button.go { background: #2f6fed; border-color: #2f6fed; color: #fff; }
</style>
</head>
<body>
<div id="wait">Opening the board...</div>
<iframe id="canvas" src="${url}"></iframe>
<div id="fail">
  <p id="failText">The board server did not answer on port ${port}.</p>
  <button class="go" id="again">Reload the board</button>
  <button id="showLog">Show the server log</button>
</div>
<script>
  const vscode = acquireVsCodeApi();
  const frame = document.getElementById('canvas');
  const fail = document.getElementById('fail');
  document.getElementById('showLog').addEventListener('click', () => vscode.postMessage({ type: 'log' }));
  document.getElementById('again').addEventListener('click', () => {
    fail.style.display = 'none';
    heard = false;
    frame.src = ${JSON.stringify(url)};
    // And the extension makes sure a server is behind it, moving the tab if it is now on
    // another port.
    vscode.postMessage({ type: 'reconnect' });
    watch();
  });

  // The board says something the moment it is up. A tab that hears nothing was left as a
  // bare panel when the server restarted under it or the page never loaded, so after a
  // while it says so, offers the one thing that fixes it, and has the extension check the
  // server. A server that stops later is the extension's to notice: it sees the exit.
  let heard = false;
  let timer = 0;
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (heard) return;
      document.getElementById('failText').textContent = 'The board did not come up. Its server may have restarted.';
      fail.style.display = 'block';
      vscode.postMessage({ type: 'reconnect' });
    }, 12000);
  };
  watch();

  window.addEventListener('message', ev => {
    // From the board itself, on to the extension; from the extension, on to the board.
    if (ev.source === frame.contentWindow) {
      heard = true;
      if (fail.style.display === 'block') fail.style.display = 'none';
      vscode.postMessage(ev.data);
    }
    else frame.contentWindow.postMessage(ev.data, '*');
  });
</script>
</body>
</html>`;
}

async function openInBrowser(canvas, route) {
  const port = await ensureServer(canvas);
  if (!port) return;
  vscode.env.openExternal(vscode.Uri.parse(`http://localhost:${port}/#/${route || 'pages'}`));
}

module.exports = {
  VIEW_TYPE, BoardEditor, openCanvas, openSetup, openInBrowser, postToPanel, tellTheme, editorTheme,
  restartBoard
};
