// One studio per open repo, so nothing here takes a project: the server already knows
// which folder it is rooted at.

// Whether the board server is answering at all.
//
// When it stops (the editor closed it, it restarted, the machine slept) every frame on the
// board was asking on its own and saying so on its own, and fifty cards reading "the board
// server is not answering" is fifty ways of saying one thing. So it is known here, once:
// any request that gets no answer marks it down, any answer marks it up, and so does Vite's
// own socket, which notices first. The board shows one banner and the frames wait quietly.
const health = { down: false, since: 0, listeners: new Set() };
const setDown = down => {
  if (health.down === down) return;
  health.down = down;
  health.since = down ? Date.now() : 0;
  for (const fn of [...health.listeners]) fn();
};
export const serverDown = () => health.down;
export function onServerHealth(fn) {
  health.listeners.add(fn);
  return () => health.listeners.delete(fn);
}
// Resolves once the server answers again, or at once if it already does.
export const serverBack = () => (health.down
  ? new Promise(resolve => { const off = onServerHealth(() => { if (!health.down) { off(); resolve(); } }); })
  : Promise.resolve());
// Every request goes through here, so the one place that knows is never out of date.
const reach = async (url, options) => {
  try {
    const res = await fetch(url, options);
    setDown(false);
    return res;
  } catch (err) {
    // Given up on purpose is not the server going away.
    if (err && err.name !== 'AbortError') setDown(true);
    throw err;
  }
};
if (import.meta.hot) {
  import.meta.hot.on('vite:ws:disconnect', () => setDown(true));
  import.meta.hot.on('vite:ws:connect', () => setDown(false));
}
// While it is down, it is asked now and then whether it is back, so the banner goes away
// on its own rather than only when somebody presses Reload.
let probing = 0;
onServerHealth(() => {
  clearInterval(probing);
  if (!health.down) return;
  probing = setInterval(() => { fetch('/__api/studio', { method: 'HEAD' }).then(() => setDown(false), () => {}); }, 3000);
});

// A refusal carries the server's own sentence when it sent one, so a dialog can say what
// went wrong ("Not exported. This page did not compile: ...") instead of only that it did.
const json = async (url, options) => {
  const res = await reach(url, options);
  if (!res.ok) {
    let said = '';
    try { said = (await res.json()).error || ''; } catch (_) {}
    const err = new Error(said || `${options?.method || 'GET'} ${url} failed: ${res.status}`);
    err.status = res.status;
    err.said = said;
    throw err;
  }
  return res.json();
};

const send = (url, method, body) =>
  json(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const getStudio = () => json('/__api/studio');
// Which frames somebody is working on. The list is the file `.working`, written by the
// agent doing the work; this writes it from the board, which is how a frame that was
// left marked as being designed is let go: the ids given are the ones still being worked
// on, and an empty list clears it.
export const putWorking = ids => send('/__api/working', 'PUT', { ids });
// Whether a frame's page is really being served, so the board can wait instead of
// showing whatever error page the framework would have shown.
export const isReady = page => json(`/__api/ready?page=${encodeURIComponent(page)}`);
export const getPage = page => json(`/__api/page?page=${encodeURIComponent(page)}`);
export const putPage = (page, body) => send(`/__api/page?page=${encodeURIComponent(page)}`, 'PUT', body);
export const newPage = title => send('/__api/page/new', 'POST', { title });
// A frame at an exact size, as a file in .designbook/pages.
export const newFrame = (title, width, height, { section, after, grow } = {}) =>
  send('/__api/frame/new', 'POST', { title, width, height, section, after, grow });
// What a frame is called. The file is renamed with it, keeping its number, and every
// mention of it on the board moves across.
export const renameFrame = (page, title) => send('/__api/frame/rename', 'POST', { page, title });
// A frame made here, thrown away: the file goes to .designbook/.trash.
// Looking for something: the names of frames first, then what is written inside them.
export const find = q => json(`/__api/find?q=${encodeURIComponent(q)}`);
// How tall a frame's page really is, drawn and measured in a real browser. The board
// cannot measure a live page itself: it is another address, and a copy of it served from
// here never finishes drawing itself.
export const measurePage = (url, width, viewport, id) => send('/__api/measure', 'POST', { url, width, viewport, id });
// Each height a page reaches while it is being measured, so a frame can grow as it loads.
export function onMeasure(handler) {
  if (!import.meta.hot) return () => {};
  import.meta.hot.on('studio:measure', handler);
  return () => import.meta.hot.off('studio:measure', handler);
}
// A frame's picture, drawn once by the headless browser and kept on disk: what a frame
// shows while it is too small to run, or has not finished loading. `again` throws away the
// old one first. Answers when it is drawn, or says why it cannot be yet.
export const ensurePoster = (page, again) => send('/__api/poster', 'POST', { page, again: !!again });
// Read the board again and draw every frame again, the way a change on disk does.
export const reloadBoard = () => send('/__api/reload', 'POST', {});
// The board's own commits on the branch you are on, and going back to one.
export const boardHistory = () => send('/__api/history', 'GET');
export const boardRevert = sha => send('/__api/history/revert', 'POST', { sha });
// Told when the board has saved a change of its own.
export function onHistory(handler) {
  if (!import.meta.hot) return () => {};
  import.meta.hot.on('studio:history', handler);
  return () => import.meta.hot.off('studio:history', handler);
}
// Told when a picture has been drawn, or could not be yet. Asking for one answers at once
// and the picture comes later, over the same socket as every other change on the board.
export function onPoster(handler) {
  if (!import.meta.hot) return () => {};
  import.meta.hot.on('studio:poster', handler);
  return () => import.meta.hot.off('studio:poster', handler);
}
// Look at a frame the way a designer would: contrast, cut off edges, small targets.
export const checkFrame = page => send('/__api/check', 'POST', { page });
export const deleteFrame = page => send('/__api/frame/delete', 'POST', { page });
export const exportFrame = (page, options) => send('/__api/export', 'POST', { page, ...options });
// A whole section: `kind` is 'pdf', 'sheet' (one picture) or 'images' (a folder).
export const exportSection = (section, options) =>
  fetch('/__api/export/section', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ section, ...options }) })
    .then(r => r.json());
export const canExport = () => json('/__api/export/can');
export const putPositions = frames => send('/__api/positions', 'PUT', { frames });
// The sections of the board, in order, each with the frames it holds in order.
export const getSections = () => json('/__api/sections').then(r => r.sections);
export const putSections = sections => send('/__api/sections', 'PUT', { sections });
// Sections side by side ('across') or one under another ('down').
export const putArrange = arrange => send('/__api/settings', 'PUT', { arrange });
// The board's own modes, saved in its file: `arrange`, `history` ('on' or 'off') and
// `scanHtml` (whether this board wants the project's HTML files).
export const putSettings = patch => send('/__api/settings', 'PUT', patch);
// One frame to another section, or to another place in its own. `after` is a frame to
// land behind, `to` a place counted from the left, or 'start' or 'end'.
export const moveFrame = (page, where) => send('/__api/frame/move', 'POST', { page, ...where });
// What the design is for, and what every agent is told because of it. `section` for one
// section's own answers over the board's.
export const getTargets = () => json('/__api/targets');
export const putTargets = (targets, section) => send('/__api/targets', 'PUT', { targets, section: section || undefined });
// The project's own values under the kit's names, and one of them set by hand.
export const getSystem = () => json('/__api/system');
export const putRole = (role, value) => send('/__api/system', 'PUT', { role, value });
export const getBoard = () => json('/__api/board');
export const putBoard = patch => send('/__api/board', 'PUT', patch);
export const getRefs = () => json('/__api/refs').then(r => r.refs);
export const getProject = () => json('/__api/project');
export const enablePreview = () => send('/__api/preview/enable', 'POST', {});
export const disablePreview = () => send('/__api/preview/disable', 'POST', {});
export const getPalette = () => json('/__api/palette');
// Setting this repo up, which is everything a board with no file yet can do.
export const runSetup = () => send('/__api/setup', 'POST', {});
// The pictures the repo holds, where it holds them, recorded by that setup pass.
export const getAssets = () => json('/__api/assets');
export const putToken = (file, scope, name, value) =>
  send('/__api/tokens', 'PUT', { file, scope, name, value });
export const deleteToken = (file, scope, name) =>
  send('/__api/tokens', 'PUT', { file, scope, name, value: null });
export const getTokens = file => json(`/__api/tokens${file ? `?file=${encodeURIComponent(file)}` : ''}`);
export const putRefs = items => send('/__api/refs', 'PUT', { items });
// Thrown away, not destroyed: the file goes to .designbook/.trash.
export const deleteRef = name => send('/__api/ref/delete', 'POST', { name });
export const getBrief = page => fetch(`/__api/brief${page ? `?page=${encodeURIComponent(page)}` : ''}`).then(r => r.text());

export const upload = (name, buffer) =>
  fetch(`/__api/upload?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: buffer
  });

// Changes made anywhere in the workspace arrive here: the canvas server watches the
// project and announces a rebuild over Vite's socket. Several VS Code windows can be
// open on the same project and all of their boards stay current.
// The setup pass, step by step, as it happens. It comes over the same socket as every
// other change, because it is one: the board is being made out of the repo.
export function onSetupStep(handler) {
  if (!import.meta.hot) return () => {};
  import.meta.hot.on('studio:setup', handler);
  return () => import.meta.hot.off('studio:setup', handler);
}

export function onStudioChanged(handler) {
  if (!import.meta.hot) return () => {};
  const live = () => handler();
  import.meta.hot.on('studio:changed', live);
  import.meta.hot.on('studio:live', live);
  return () => {
    import.meta.hot.off('studio:changed', live);
    import.meta.hot.off('studio:live', live);
  };
}

// ── reading a frame, one element at a time ──────────────────────────────────
//
// These answer with the error rather than throwing on it: a page that is not being served
// yet or an element that has gone is something to say on the panel, not an exception.
const ask = (url, body, signal) => reach(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  signal
}).then(r => r.json().catch(() => ({ error: `the board server answered ${r.status}` })));

// Every element on the frame that can be seen, with its box, its words and its classes.
// `signal` lets a request nobody wants any more be given up, which frees the connection it
// was holding: a scan takes seconds, and a browser only keeps six to one address.
export const scanFrame = (page, fresh, signal) => ask('/__api/scan', { page, fresh: !!fresh }, signal);
// One element in full: its styles, its tokens, the file and line it was written in.
export const elementDetail = (page, i) => ask('/__api/element', { page, i });
// The same eye as a frame's check, over one element and what is inside it.
export const auditElement = (page, i) => ask('/__api/audit', { page, i });
// A picture of it: `element` alone, `context` with the frame around it and the element
// boxed, `marked` for several at once, each with its number.
export const shotOf = (page, body) => ask('/__api/shot', { page, ...body });
export const shotRegion = (page, rect) => ask('/__api/shot/rect', { page, ...rect });
export const shotStatesOf = (page, i, find) => ask('/__api/shot/states', { page, i, find });
export const shotSizesOf = (page, find, widths) => ask('/__api/shot/sizes', { page, find, widths });
// Remembering how an element looked, with the project's files as they were, and coming back.
export const rememberLook = (page, i, label, find) => ask('/__api/remember', { page, i, label, find });
// Opens the page in the headless browser ahead of the first question that needs it.
export const warmFrame = page => ask('/__api/warm', { page });
export const compareLook = (page, id) => ask('/__api/compare', { page, id });
export const undoLook = (page, id, files) => ask('/__api/undo', { page, id, files });
export const redoLook = (page, id) => ask('/__api/redo', { page, id });
export const getRemembered = page => json(`/__api/remembered?page=${encodeURIComponent(page)}`).then(r => r.items);
// A picture made in the board, kept where the others are so it can be pasted the same way.
export const savePicture = (blob, label) =>
  fetch(`/__api/shot/save?label=${encodeURIComponent(label || 'picture')}`, { method: 'PUT', body: blob })
    .then(r => r.json());
export const pictureUrl = name => `/__api/shotfile?name=${encodeURIComponent(name)}`;

// Keeping the board's files on the repo's default branch, whatever branch is checked out.
// The state arrives here once and then over the socket as it changes.
