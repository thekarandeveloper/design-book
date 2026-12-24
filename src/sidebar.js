// The sidebar: one board at a time, in the same three views as the board itself.
//
// It was a tree of board names, which said which boards exist and nothing about what is on
// them. Now it is the board's own table of contents: Screens lists every section and every
// frame in it, and pressing one takes the open board there; Design system lists the
// colours, the type, the spacing, the components and the parts; Moodboard takes pictures
// dropped on it and lists what is already there.
//
// It is a webview, not a tree, because a tree cannot show a colour, a picture of a frame,
// or take a file dropped on it. Everything it shows comes from the board server, through
// this file: the webview itself never talks to the server, so it needs no network rights
// and no knowledge of ports.

const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const state = require('./state');
const { canvases, canvasForBoard, foldersWithoutCanvas, forgetBoards } = require('./boards');
const { request, ensureServer, releaseServer } = require('./server');
const { openCanvas, postToPanel } = require('./board-editor');

const VIEW_ID = 'designbook.sidebar';
const PICKED = 'designbook.sidebar.board';
const ART = /\.(png|jpe?g|webp|avif|gif|svg|mp4|webm|mov|url)$/i;

const log = line => state.log && state.log.appendLine(line);

class Sidebar {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.canvas = null;     // the board on show
    this.port = 0;          // its server, once there is one
    this.held = '';         // the board whose server the sidebar is keeping up
    this.selected = '';     // the frame the board has chosen
    this.boardView = '';    // the view the board has up
    this.pending = new Map(); // board id -> the message to send once its board is up
    this.soon = null;
    this.seq = 0;
    this.wanted = new Set();  // frames whose picture has been asked for and not drawn yet
    this.watching = null;     // the timer that looks again while pictures are being drawn
  }

  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.file(path.join(state.extensionPath, 'media', 'sidebar'));
    view.webview.options = { enableScripts: true, localResourceRoots: [media, vscode.Uri.file(posterCache())] };
    view.webview.html = html(view.webview, media);
    view.webview.onDidReceiveMessage(msg => this.onMessage(msg).catch(err => {
      log(`[design book] sidebar: ${err.message}`);
      this.post({ type: 'error', text: err.message });
    }));
    view.onDidChangeVisibility(() => {
      if (view.visible) this.refresh();
      else this.letGo();
    });
    view.onDidDispose(() => { this.letGo(); this.view = null; });
  }

  post(message) {
    if (this.view) this.view.webview.postMessage(message);
  }

  // The board to show: the one picked here last, if it still exists, else the board in
  // front, else the first one in the workspace.
  pick() {
    const all = canvases();
    const id = this.canvas?.id || this.context.workspaceState.get(PICKED);
    return all.find(c => c.id === id) || all.find(c => state.panels.has(c.id)) || all[0] || null;
  }

  choose(canvas) {
    if (!canvas || canvas.id === this.canvas?.id) return;
    this.letGo();
    this.wanted.clear();
    clearTimeout(this.watching);
    this.canvas = canvas;
    this.port = 0;
    this.selected = '';
    this.boardView = '';
    this.context.workspaceState.update(PICKED, canvas.id);
    this.refresh(true);
  }

  // The board in front changed: the sidebar follows it.
  boardActive(canvas) {
    if (canvas && this.view?.visible) this.choose(canvasForBoard(canvas.file));
  }

  // A server kept up for the sidebar alone is given back when the sidebar stops looking,
  // and stops a minute later unless a board tab holds it.
  letGo() {
    if (this.held) releaseServer(this.held);
    this.held = '';
  }

  // Asked often, by every watcher at once, so it runs once after the noise has settled.
  refresh(now) {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.load().catch(err => {
      log(`[design book] sidebar: ${err.message}`);
      this.post({ type: 'error', text: 'The board server did not answer. The log says why.' });
    }), now ? 0 : 250);
  }

  async load() {
    if (!this.view || !this.view.visible) return;
    forgetBoards();
    const mine = ++this.seq;
    const canvas = this.canvas = this.pick();
    const boards = canvases().map(c => ({ id: c.id, name: c.name, where: where(c.folder) }));
    const setup = foldersWithoutCanvas().map(f => ({ folder: f, name: path.basename(f).replace(/^\d+-/, '') }));

    if (!canvas) {
      this.post({ type: 'empty', boards, setup });
      return;
    }
    this.post({ type: 'board', board: { id: canvas.id, name: canvas.name, where: where(canvas.folder) }, boards, setup });

    const port = await ensureServer(canvas);
    if (mine !== this.seq) return;
    if (!port) {
      this.post({ type: 'error', text: 'The board server did not start. The log says why.' });
      return;
    }
    this.port = port;
    this.held = canvas.id;

    const get = (route, fallback) => request(port, route).catch(() => fallback);
    const [studio, refs, project, palette, tokens, assets] = await Promise.all([
      get('/__api/studio', null),
      get('/__api/refs', { refs: [] }),
      get('/__api/project', {}),
      get('/__api/palette', {}),
      get('/__api/tokens', {}),
      get('/__api/assets', {})
    ]);
    if (mine !== this.seq || !studio) return;

    const base = `http://localhost:${port}`;
    const pages = (studio.pages || []).map(p => ({
      id: p.id,
      title: p.title || p.id,
      kind: p.kind,
      file: p.file || '',
      size: p.screen || p.frame || null,
      // From disk when it has been drawn: the server's own address answers without a
      // cache, so every redraw of this list would have fetched every picture again.
      poster: p.posterFile && this.view
        ? this.view.webview.asWebviewUri(vscode.Uri.file(p.posterFile)).toString() + `?v=${p.poster || ''}`
        : ''
    }));

    const t = tokens.tokens || {};
    const system = {
      colours: (t.colours || []).map(c => ({ name: c.name, value: c.value })),
      lengths: (t.lengths || []).map(c => ({ name: c.name, value: c.value })),
      fonts: (t.fonts || []).map(c => ({ name: c.name, value: c.value })),
      // What the repo writes most, for a board whose project declares no tokens of its own.
      palette: (palette.colours || []).map(c => ({ value: c.value, count: c.count })),
      paletteFonts: (palette.fonts || []).map(f => (typeof f === 'string' ? f : f.value || f.name)).filter(Boolean),
      spacing: (palette.spacing || []).map(s => (typeof s === 'object' ? s.value : s)).filter(Boolean),
      components: (project.components || []).map(c => ({
        name: c.name, file: path.join(project.root || canvas.folder, c.file), dir: c.dir || '', language: c.language || ''
      })),
      parts: list(path.join(canvas.root, 'parts')).map(f => ({ name: f.replace(/\.[^.]+$/, ''), file: path.join(canvas.root, 'parts', f) }))
    };

    const repo = assets.repo || '';
    const own = kind => (assets[kind] || [])
      .filter(i => ART.test(i.file))
      .slice(0, 80)
      .map(i => ({ name: path.basename(i.file), file: path.join(repo, i.file), url: `${base}/@repo/${i.file.split('/').map(encodeURIComponent).join('/')}` }));

    const mood = {
      refs: (refs.refs || []).map(r => ({
        name: r.name, kind: r.kind, note: r.note || '', tags: r.tags || [],
        url: base + r.url, file: path.join(canvas.root, 'refs', r.name)
      })),
      own: { Logos: own('logos'), Icons: own('icons'), Images: own('images') }
    };

    // Pictures asked for and drawn since: no longer waited on. While any are still being
    // drawn the list is read again every few seconds, so they appear as they arrive.
    for (const p of studio.pages || []) if (p.posterFile) this.wanted.delete(p.id);
    clearTimeout(this.watching);
    if (this.wanted.size && Date.now() < (this.wantedUntil || 0)) {
      this.watching = setTimeout(() => this.refresh(true), 3000);
    }

    this.post({
      type: 'data',
      board: { id: canvas.id, name: canvas.name, where: where(canvas.folder), live: !!studio.live?.configured },
      sections: (studio.sections || []).map(s => ({ id: s.id, name: s.name, frames: s.frames || [] })),
      pages,
      system,
      mood,
      selected: this.selected,
      view: this.boardView || 'pages',
      open: state.panels.has(canvas.id)
    });
  }

  // What the board says, on its way to the sidebar.
  fromBoard(canvas, msg) {
    if (!this.canvas || canvas.id !== this.canvas.id) return;
    if (msg.type === 'selected') {
      this.selected = msg.id || '';
      this.post({ type: 'selected', id: this.selected });
    }
    if (msg.type === 'view') {
      this.boardView = msg.view || '';
      this.post({ type: 'view', view: this.boardView });
    }
    if (msg.type === 'ready') {
      const held = this.pending.get(canvas.id);
      this.pending.delete(canvas.id);
      this.post({ type: 'open', open: true });
      if (held) setTimeout(() => postToPanel(canvas, held), 350);
    }
    if (msg.type === 'changed') this.refresh();
  }

  // To the board: sent now if its tab is open, held until it has loaded if not.
  async toBoard(message, route) {
    const canvas = this.canvas;
    if (!canvas) return;
    if (state.panels.has(canvas.id)) {
      postToPanel(canvas, message);
      try { state.panels.get(canvas.id).reveal(undefined, true); } catch (_) {}
      return;
    }
    this.pending.set(canvas.id, message);
    await openCanvas(canvas, route || 'pages');
  }

  async onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const canvas = this.canvas;
    switch (msg.type) {
      case 'hello': return this.refresh(true);
      case 'refresh': forgetBoards(); return this.refresh(true);
      case 'pickBoard': {
        const next = canvases().find(c => c.id === msg.id);
        if (next) this.choose(next);
        return;
      }
      // No folder named: the editor asks which, from the folders that have no board.
      case 'setUp': return vscode.commands.executeCommand('designbook.setUp', msg.folder || undefined);
      case 'newBoard': return vscode.commands.executeCommand('designbook.newCanvas');
      case 'command': {
        const allowed = ['askClaude', 'copyContext', 'openInBrowser', 'revealFolder', 'restart', 'showLog', 'linkClaude', 'newScreen', 'syncTokens'];
        if (!allowed.includes(msg.name)) return;
        await vscode.commands.executeCommand('designbook.' + msg.name, { canvas });
        if (msg.name === 'restart') this.refresh();
        return;
      }
      case 'tab': {
        if (!canvas) return;
        const route = ['pages', 'system', 'targets', 'moodboard'].includes(msg.view) ? msg.view : 'pages';
        // Only an open board follows: switching the sidebar's view is looking, and should
        // not open a tab nobody asked for.
        if (state.panels.has(canvas.id)) postToPanel(canvas, { type: 'route', route: '/' + route });
        return;
      }
      case 'openBoard': return canvas && openCanvas(canvas, msg.view || 'pages');
      case 'focusFrame':
        if (typeof msg.id === 'string') return this.toBoard({ type: 'focusFrame', id: msg.id }, 'pages');
        return;
      case 'focusSection':
        if (typeof msg.id === 'string') return this.toBoard({ type: 'focusSection', id: msg.id }, 'pages');
        return;
      case 'wantPosters': {
        // The rows on screen whose frame has no picture yet. The board server draws them
        // one at a time in a headless browser and keeps them, so each is asked for once.
        if (!this.port || !Array.isArray(msg.ids)) return;
        const fresh = msg.ids.filter(id => typeof id === 'string' && !this.wanted.has(id)).slice(0, 24);
        if (!fresh.length) return;
        fresh.forEach(id => this.wanted.add(id));
        this.wantedUntil = Date.now() + 120000;
        for (const id of fresh) {
          request(this.port, '/__api/poster', { method: 'POST', body: { page: id } }).catch(() => this.wanted.delete(id));
        }
        clearTimeout(this.watching);
        this.watching = setTimeout(() => this.refresh(true), 3000);
        return;
      }
      case 'openFile': return openFile(canvas, msg.file);
      case 'copy':
        if (typeof msg.text === 'string') {
          await vscode.env.clipboard.writeText(msg.text);
          vscode.window.setStatusBarMessage(`Design: ${msg.text.trim()} copied.`, 2500);
        }
        return;
      case 'moveFrame': {
        if (!this.port || typeof msg.page !== 'string') return;
        const where = { section: msg.section };
        if (msg.after !== undefined) where.after = msg.after;
        await request(this.port, '/__api/frame/move', { method: 'POST', body: { page: msg.page, ...where } });
        if (canvas && state.panels.has(canvas.id)) postToPanel(canvas, { type: 'reload' });
        return this.refresh(true);
      }
      case 'addPictures': {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: true,
          openLabel: 'Add to the moodboard',
          filters: { Pictures: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'mp4', 'webm', 'mov'] }
        });
        if (!picked?.length) return;
        return this.addFiles(picked.map(u => u.fsPath));
      }
      case 'dropUris': {
        // Dragged from the explorer: file addresses, read here where files can be read.
        const files = (msg.uris || [])
          .map(u => { try { return vscode.Uri.parse(u); } catch (_) { return null; } })
          .filter(u => u && u.scheme === 'file')
          .map(u => u.fsPath);
        const links = (msg.uris || []).filter(u => /^https?:\/\//.test(u));
        if (files.length) await this.addFiles(files);
        for (const link of links) await this.addLink(link);
        return;
      }
      case 'dropFile': {
        // Dropped from Finder: the bytes, since a webview is never told where a file was.
        if (!this.port || typeof msg.name !== 'string' || typeof msg.data !== 'string') return;
        await upload(this.port, msg.name, Buffer.from(msg.data, 'base64'));
        return this.uploaded(1);
      }
    }
  }

  async addFiles(files) {
    if (!this.port) return;
    let n = 0;
    for (const file of files) {
      if (!ART.test(file)) continue;
      try { await upload(this.port, path.basename(file), fs.readFileSync(file)); n++; }
      catch (err) { log(`[design book] could not add ${file}: ${err.message}`); }
    }
    if (n < files.length) vscode.window.showWarningMessage(`${files.length - n} of those were not pictures or videos, and were left out.`);
    return this.uploaded(n);
  }

  async addLink(link) {
    if (!this.port) return;
    const name = link.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '-').slice(0, 60) + '.url';
    await upload(this.port, name, Buffer.from(`[InternetShortcut]\nURL=${link}\n`));
    return this.uploaded(1);
  }

  uploaded(n) {
    if (!n) return;
    vscode.window.setStatusBarMessage(`Design: ${n === 1 ? 'one picture' : n + ' pictures'} added to the moodboard.`, 3000);
    if (this.canvas && state.panels.has(this.canvas.id)) postToPanel(this.canvas, { type: 'reload' });
    this.refresh(true);
  }
}

function upload(port, name, bytes) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: 'localhost', port, method: 'POST', timeout: 30000,
      path: `/__api/upload?name=${encodeURIComponent(name)}`,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length }
    }, res => {
      let text = '';
      res.on('data', c => (text += c));
      res.on('end', () => (res.statusCode >= 400 ? reject(new Error(`upload: ${res.statusCode} ${text}`)) : resolve(text)));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(bytes);
  });
}

// Nothing outside the home folder, the same rule as a tile on the board asking for a file.
function openFile(canvas, file) {
  if (typeof file !== 'string' || !file) return;
  const target = path.resolve(canvas ? canvas.root : os.homedir(), file);
  if (!target.startsWith(os.homedir() + path.sep) || !fs.existsSync(target)) return;
  return vscode.window.showTextDocument(vscode.Uri.file(target), { preview: true });
}

// Where the board server keeps the pictures of frames, the same rule as app/tools/posters.js.
function posterCache() {
  const base = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Caches')
    : process.platform === 'win32'
      ? (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
      : (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  return path.join(base, 'design-book');
}

function list(dir) {
  try { return fs.readdirSync(dir).filter(f => !f.startsWith('.')).sort(); } catch (_) { return []; }
}

// "Sakhi / 02-Platforms/00-Shared/03-Design", the way the old tree said it.
function where(folder) {
  for (const open of vscode.workspace.workspaceFolders || []) {
    const root = open.uri.fsPath;
    if (folder !== root && !folder.startsWith(root + path.sep)) continue;
    const base = path.basename(root).replace(/^\d+-/, '');
    const rel = path.relative(root, folder);
    return rel ? `${base} / ${rel}` : base;
  }
  return folder;
}

function html(webview, media) {
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'sidebar.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'sidebar.js'));
  const nonce = Array.from({ length: 24 }, () => Math.random().toString(36)[2]).join('');
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `img-src ${webview.cspSource} http://localhost:* http://127.0.0.1:* data:`,
    `media-src http://localhost:* http://127.0.0.1:*`,
    `font-src ${webview.cspSource}`
  ].join('; ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
}

module.exports = { Sidebar, VIEW_ID };
