// The sidebar's own page. Plain script, no framework: it is one list that is drawn again
// whenever the board says something changed, and a few hundred rows of HTML is quicker to
// write out than to diff.

(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};

  const S = {
    board: null, boards: [], setup: [],
    sections: [], pages: [], system: null, mood: null,
    tab: saved.tab || 'pages',
    q: '',
    shut: saved.shut || {},       // groups folded away, by key
    selected: '', open: false,
    loading: true, error: '', empty: false,
    menu: '', boardQ: '',
    copied: '', dropping: false, dragging: ''
  };

  const keep = () => vscode.setState({ tab: S.tab, shut: S.shut });
  const send = m => vscode.postMessage(m);

  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const mark = (text, q) => {
    const t = esc(text);
    if (!q) return t;
    const i = String(text).toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return t;
    return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
  };
  const has = (text, q) => !q || String(text || '').toLowerCase().includes(q.toLowerCase());

  // ── icons, drawn here so the page needs no font ──────────────────────────
  const I = {
    chev: '<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    down: '<path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    open: '<path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    more: '<circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/>',
    fit: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    code: '<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 3.5V3a1 1 0 00-1-1H3.5a1 1 0 00-1 1v6a1 1 0 001 1h.5" fill="none" stroke="currentColor" stroke-width="1.3"/>',
    search: '<circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2L13.5 13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    fold: '<path d="M4 6.5l4-3.5 4 3.5M4 9.5l4 3.5 4-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    plus: '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
    check: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    frame: '<rect x="4.5" y="2" width="7" height="12" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    link: '<path d="M7 9a2.5 2.5 0 003.5 0l2-2A2.5 2.5 0 009 3.5l-.7.7M9 7a2.5 2.5 0 00-3.5 0l-2 2A2.5 2.5 0 007 12.5l.7-.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
    refresh: '<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5V5h-2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    drop: '<path d="M8 2.5v7.5M5 7l3 3 3-3M3 11.5v1a1 1 0 001 1h8a1 1 0 001-1v-1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
  };
  const icon = (name, cls) => `<svg class="ic ${cls || ''}" viewBox="0 0 16 16" aria-hidden="true">${I[name]}</svg>`;
  const btn = (act, name, title, extra) =>
    `<button class="ib" data-act="${act}" ${extra || ''} title="${esc(title)}" aria-label="${esc(title)}">${icon(name)}</button>`;

  // ── drawing ──────────────────────────────────────────────────────────────

  function render() {
    const scroll = (document.querySelector('.body') || {}).scrollTop || 0;
    const focusedSearch = document.activeElement && document.activeElement.id;
    const caret = document.activeElement && document.activeElement.selectionStart;

    if (S.empty) {
      app.innerHTML = header() + `<div class="body"><div class="blank">
        <p class="blank-title">No board in this workspace yet</p>
        <p>A board is a file. It sits beside the code it draws, and a folder beside it holds what the board shows.</p>
        <button class="primary" data-act="newBoard">${icon('plus')} New board</button>
        ${S.setup.map(f => `<button class="ghost wide" data-act="setUp" data-folder="${esc(f.folder)}">Set up ${esc(f.name)}</button>`).join('')}
      </div></div>`;
      return;
    }

    app.innerHTML = header() + segments() + tools() +
      `<div class="body ${S.dropping ? 'is-dropping' : ''}">${body()}</div>` + menuLayer();

    const b = document.querySelector('.body');
    if (b) b.scrollTop = scroll;
    watchBlanks();
    if (focusedSearch) {
      const el = document.getElementById(focusedSearch);
      if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch (_) {} }
    }
  }

  function header() {
    const b = S.board;
    return `<header class="head">
      <button class="switch" data-act="menu" data-menu="boards" title="${esc(b ? b.where : '')}">
        <span class="switch-text">
          <span class="switch-name">${esc(b ? b.name : 'Design Book')}</span>
          <span class="switch-where">${esc(b ? b.where : (S.boards.length ? 'Pick a board' : ''))}</span>
        </span>
        ${icon('down', 'switch-chev')}
      </button>
      ${b ? btn('openBoard', 'open', 'Open the board') : ''}
      ${b ? btn('menu', 'more', 'More', 'data-menu="more"') : ''}
    </header>`;
  }

  function segments() {
    const tabs = [['pages', 'Screens'], ['system', 'Design system'], ['moodboard', 'Moodboard']];
    return `<nav class="seg" role="tablist">${tabs.map(([id, label]) =>
      `<button role="tab" aria-selected="${S.tab === id}" data-act="tab" data-tab="${id}">${label}</button>`).join('')}</nav>`;
  }

  function tools() {
    const say = { pages: 'Find a screen', system: 'Find a colour, a component...', moodboard: 'Find a reference' }[S.tab];
    return `<div class="tools">
      <label class="find">${icon('search')}<input id="q" type="search" placeholder="${say}" value="${esc(S.q)}" spellcheck="false"></label>
      ${btn('foldAll', 'fold', 'Fold or open every group')}
      ${btn('refresh', 'refresh', 'Read the board again')}
    </div>`;
  }

  function body() {
    if (S.error && !S.pages.length) return `<div class="blank"><p>${esc(S.error)}</p><button class="ghost" data-act="command" data-name="showLog">Show the log</button></div>`;
    if (S.loading && !S.pages.length) return skeleton();
    if (S.tab === 'pages') return screens();
    if (S.tab === 'system') return system();
    return moodboard();
  }

  const skeleton = () => '<div class="skel">' +
    Array.from({ length: 9 }, (_, i) => `<div class="skel-row" style="animation-delay:${i * 60}ms"></div>`).join('') + '</div>';

  // A group that folds: the same header everywhere, so every view reads the same way.
  function group(key, title, count, inner, actions, opts) {
    const shut = key in S.shut ? S.shut[key] : !!(opts && opts.shut);
    return `<section class="group ${shut ? 'is-shut' : ''}" data-key="${esc(key)}" ${opts && opts.section ? `data-section="${esc(opts.section)}"` : ''}>
      <div class="group-head" data-act="fold" data-key="${esc(key)}">
        ${icon('chev', 'group-chev')}
        <span class="group-name">${title}</span>
        <span class="count">${count}</span>
        <span class="group-actions">${actions || ''}</span>
      </div>
      <div class="group-body">${shut ? '' : inner}</div>
    </section>`;
  }

  // ── Screens ──────────────────────────────────────────────────────────────

  function screens() {
    const byId = Object.fromEntries(S.pages.map(p => [p.id, p]));
    const seen = new Set();
    const groups = S.sections.map(sec => {
      const frames = sec.frames.map(id => byId[id]).filter(Boolean);
      frames.forEach(f => seen.add(f.id));
      return { sec, frames };
    });
    // Anything the board has that no section claims, so nothing is missing from the list.
    const loose = S.pages.filter(p => !seen.has(p.id));
    if (loose.length) groups.push({ sec: { id: '', name: 'Not in a section' }, frames: loose });

    const q = S.q.trim();
    const out = groups.map(({ sec, frames }) => {
      const hits = q ? frames.filter(f => has(f.title, q) || has(sec.name, q)) : frames;
      if (q && !hits.length) return '';
      const rows = hits.map(f => frameRow(f, sec.id, q)).join('') ||
        `<div class="row-empty" data-drop-end="${esc(sec.id)}">Drag a screen here</div>`;
      const actions = sec.id ? btn('focusSection', 'fit', 'Show this section on the board', `data-id="${esc(sec.id)}"`) : '';
      return group('s:' + sec.id, mark(sec.name, q), q ? `${hits.length}/${frames.length}` : frames.length, rows, actions, { section: sec.id });
    }).join('');

    const total = S.pages.length;
    return (out || `<p class="none">No screen is called "${esc(q)}".</p>`) +
      `<p class="foot">${total} screen${total === 1 ? '' : 's'} in ${S.sections.length} section${S.sections.length === 1 ? '' : 's'}${S.open ? '' : ' &middot; pressing one opens the board'}</p>`;
  }

  function frameRow(f, section, q) {
    const size = f.size ? `${Math.round(f.size.width)} &times; ${Math.round(f.size.height)}` : '';
    const tall = f.size && f.size.height > f.size.width;
    return `<div class="row frame ${S.selected === f.id ? 'is-on' : ''} ${S.dragging === f.id ? 'is-dragged' : ''}"
        tabindex="0" draggable="true" data-act="focusFrame" data-id="${esc(f.id)}" data-section="${esc(section)}" title="${esc(f.title)}">
      <span class="thumb ${tall ? 'is-tall' : 'is-wide'} ${f.poster ? '' : 'is-blank'}">${f.poster ? `<img loading="lazy" src="${esc(f.poster)}" alt="" data-fallback="1">` : ''}${icon('frame', 'thumb-ph')}</span>
      <span class="row-text"><span class="row-name">${mark(f.title, q)}</span><span class="row-meta">${size}</span></span>
      <span class="row-actions">
        ${f.file ? btn('openFile', 'code', 'Open its file', `data-file="${esc(f.file)}"`) : ''}
        ${btn('copy', 'copy', 'Copy its name', `data-text="${esc(f.title)}"`)}
      </span>
    </div>`;
  }

  // ── Design system ────────────────────────────────────────────────────────

  function system() {
    const sys = S.system;
    if (!sys) return skeleton();
    const q = S.q.trim();
    const parts = [];

    const declared = sys.colours.length > 0;
    const colours = (declared ? sys.colours : sys.palette.map((c, i) => ({ name: '', value: c.value, count: c.count })))
      .filter(c => has(c.name, q) || has(c.value, q));
    if (colours.length) {
      const grid = `<div class="swatches">${colours.map(c => `
        <button class="swatch ${S.copied === c.value ? 'is-copied' : ''}" data-act="copy" data-text="${esc(c.name ? `var(${c.name})` : c.value)}" title="Copy ${esc(c.name ? `var(${c.name})` : c.value)}">
          <span class="chip" style="background:${esc(c.value)}"></span>
          <span class="swatch-text">
            <span class="swatch-name">${c.name ? mark(c.name.replace(/^--/, ''), q) : mark(c.value, q)}</span>
            <span class="swatch-value">${S.copied === (c.name ? `var(${c.name})` : c.value) ? 'Copied' : (c.name ? esc(c.value) : `${c.count} use${c.count === 1 ? '' : 's'}`)}</span>
          </span>
        </button>`).join('')}</div>` + (declared ? '' : '<p class="note">Counted across the repo: it declares no colour tokens of its own.</p>');
      parts.push(group('d:colours', 'Colours', colours.length, grid, btn('openBoard', 'open', 'Show on the board', 'data-view="system"')));
    }

    const fonts = (sys.fonts.length ? sys.fonts.map(f => ({ name: f.name, value: f.value })) : sys.paletteFonts.map(v => ({ name: '', value: v })))
      .filter(f => has(f.name, q) || has(f.value, q));
    if (fonts.length) {
      parts.push(group('d:type', 'Type', fonts.length, fonts.map(f => `
        <button class="row type" data-act="copy" data-text="${esc(f.name ? `var(${f.name})` : f.value)}" title="Copy">
          <span class="aa" style="font-family:${esc(f.value)}">Aa</span>
          <span class="row-text"><span class="row-name">${mark(f.name ? f.name.replace(/^--/, '') : f.value, q)}</span><span class="row-meta">${f.name ? esc(f.value) : ''}</span></span>
        </button>`).join('')));
    }

    const lengths = (sys.lengths.length ? sys.lengths : sys.spacing.map(v => ({ name: '', value: v })))
      .filter(l => has(l.name, q) || has(l.value, q));
    if (lengths.length) {
      parts.push(group('d:space', 'Spacing', lengths.length, `<div class="space">${lengths.map(l => {
        const px = Math.min(100, parseFloat(l.value) || 0);
        return `<button class="space-row" data-act="copy" data-text="${esc(l.name ? `var(${l.name})` : l.value)}" title="Copy">
          <span class="space-bar" style="width:${Math.max(2, px)}%"></span>
          <span class="space-name">${mark(l.name ? l.name.replace(/^--/, '') : l.value, q)}</span>
          <span class="space-value">${l.name ? esc(l.value) : ''}</span>
        </button>`;
      }).join('')}</div>`));
    }

    const comps = sys.components.filter(c => has(c.name, q) || has(c.dir, q));
    if (comps.length) {
      parts.push(group('d:components', 'Components', comps.length, comps.map(c => `
        <div class="row file" tabindex="0" data-act="openFile" data-file="${esc(c.file)}" title="${esc(c.file)}">
          <span class="badge">${esc((c.language || '').slice(0, 5))}</span>
          <span class="row-text"><span class="row-name">${mark(c.name, q)}</span><span class="row-meta">${esc(c.dir)}</span></span>
          <span class="row-actions">${btn('copy', 'copy', 'Copy its name', `data-text="${esc(c.name)}"`)}</span>
        </div>`).join('')));
    }

    const own = sys.parts.filter(p => has(p.name, q));
    if (own.length) {
      parts.push(group('d:parts', 'Parts on this board', own.length, own.map(p => `
        <div class="row file" tabindex="0" data-act="openFile" data-file="${esc(p.file)}" title="${esc(p.file)}">
          <span class="badge">part</span>
          <span class="row-text"><span class="row-name">${mark(p.name, q)}</span></span>
          <span class="row-actions">${btn('copy', 'copy', 'Copy its name', `data-text="${esc(p.name)}"`)}</span>
        </div>`).join('')));
    }

    return parts.join('') || `<p class="none">${q ? `Nothing here is called "${esc(q)}".` : 'This board has no design system yet.'}</p>`;
  }

  // ── Moodboard ────────────────────────────────────────────────────────────

  function moodboard() {
    const mood = S.mood;
    if (!mood) return skeleton();
    const q = S.q.trim();
    const parts = [`<div class="dropzone" data-act="addPictures">
      ${icon('drop', 'dz-icon')}
      <span class="dz-title">Drop pictures, videos or links</span>
      <span class="dz-sub">or press to pick them &middot; kept in .designbook/refs</span>
    </div>`];

    const refs = mood.refs.filter(r => has(r.name, q) || has(r.note, q) || r.tags.some(t => has(t, q)));
    const byTag = new Map();
    for (const r of refs) {
      const tag = r.tags[0] || 'Not sorted';
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(r);
    }
    for (const [tag, list] of byTag) {
      parts.push(group('m:' + tag, esc(tag), list.length, `<div class="tiles">${list.map(r => tile(r, q)).join('')}</div>`,
        btn('openBoard', 'open', 'Show on the board', 'data-view="moodboard"')));
    }
    if (!mood.refs.length) parts.push('<p class="note center">Nothing on the moodboard yet.</p>');
    else if (!refs.length) parts.push(`<p class="none">No reference says "${esc(q)}".</p>`);

    for (const [name, list] of Object.entries(mood.own)) {
      const hits = list.filter(i => has(i.name, q));
      if (!hits.length) continue;
      parts.push(group('o:' + name, `${name} <span class="dim">in the repo</span>`, hits.length,
        `<div class="tiles small">${hits.map(i => tile({ ...i, kind: /\.(mp4|webm|mov)$/i.test(i.name) ? 'video' : 'image' }, q)).join('')}</div>`, '', { shut: true }));
    }
    return parts.join('');
  }

  function tile(r, q) {
    const art = r.kind === 'video'
      ? `<video src="${esc(r.url)}" muted playsinline preload="metadata"></video>`
      : r.kind === 'image' || /\.(png|jpe?g|webp|avif|gif|svg)$/i.test(r.name)
        ? `<img loading="lazy" src="${esc(r.url)}" alt="">`
        : `<span class="tile-link">${icon('link')}</span>`;
    return `<div class="tile" tabindex="0" data-act="openFile" data-file="${esc(r.file)}" title="${esc(r.note || r.name)}">
      <span class="tile-art">${art}</span>
      <span class="tile-name">${mark(r.name, q)}</span>
      <span class="tile-actions">${btn('copy', 'copy', 'Copy its name', `data-text="${esc(r.name)}"`)}</span>
    </div>`;
  }

  // ── menus ────────────────────────────────────────────────────────────────

  function menuLayer() {
    if (!S.menu) return '';
    if (S.menu === 'more') {
      const items = [
        ['askClaude', 'Ask Claude about this board'],
        ['copyContext', 'Copy the board for Claude'],
        ['newScreen', 'New screen'],
        ['-'],
        ['openInBrowser', 'Open in the browser'],
        ['revealFolder', 'Show the folder'],
        ['-'],
        ['restart', 'Restart the board server'],
        ['showLog', 'Show the log']
      ];
      return `<div class="scrim" data-act="closeMenu"></div><div class="menu menu-more" role="menu">${items.map(([name, label]) =>
        name === '-' ? '<hr>' : `<button role="menuitem" data-act="command" data-name="${name}">${label}</button>`).join('')}</div>`;
    }
    const q = S.boardQ.trim();
    const list = S.boards.filter(b => has(b.name, q) || has(b.where, q));
    return `<div class="scrim" data-act="closeMenu"></div><div class="menu menu-boards" role="menu">
      ${S.boards.length > 6 ? `<label class="find in-menu">${icon('search')}<input id="bq" type="search" placeholder="Find a board" value="${esc(S.boardQ)}" spellcheck="false"></label>` : ''}
      <div class="menu-list">${list.map(b => `
        <button role="menuitem" class="board-item ${S.board && S.board.id === b.id ? 'is-on' : ''}" data-act="pickBoard" data-id="${esc(b.id)}">
          <span class="board-check">${S.board && S.board.id === b.id ? icon('check') : ''}</span>
          <span class="switch-text"><span class="switch-name">${mark(b.name, q)}</span><span class="switch-where">${mark(b.where, q)}</span></span>
        </button>`).join('') || '<p class="none">No board is called that.</p>'}
      </div>
      <hr>
      <button role="menuitem" data-act="newBoard">${icon('plus')} New board</button>
      ${S.setup.length ? `<button role="menuitem" class="dim-item" data-act="setUp" data-folder="">Set up a folder that has no board</button>` : ''}
    </div>`;
  }

  // ── what the person does ────────────────────────────────────────────────

  app.addEventListener('click', ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    // A button inside a row is its own action, not the row's.
    if (el.classList.contains('ib') || act !== 'focusFrame') ev.stopPropagation();

    switch (act) {
      case 'tab':
        S.tab = el.dataset.tab; S.q = ''; keep(); render();
        send({ type: 'tab', view: S.tab });
        break;
      case 'fold': {
        if (ev.target.closest('.group-actions')) return;
        const key = el.dataset.key;
        const node = el.closest('.group');
        S.shut[key] = !node.classList.contains('is-shut');
        keep(); render();
        break;
      }
      case 'foldAll': {
        const keys = [...document.querySelectorAll('.group')].map(g => g.dataset.key);
        const anyOpen = [...document.querySelectorAll('.group')].some(g => !g.classList.contains('is-shut'));
        for (const k of keys) S.shut[k] = anyOpen;
        keep(); render();
        break;
      }
      case 'focusFrame':
        S.selected = el.dataset.id;
        document.querySelectorAll('.frame.is-on').forEach(n => n.classList.remove('is-on'));
        el.classList.add('is-on');
        send({ type: 'focusFrame', id: el.dataset.id });
        break;
      case 'focusSection': send({ type: 'focusSection', id: el.dataset.id }); break;
      case 'openFile': send({ type: 'openFile', file: el.dataset.file }); break;
      case 'copy': {
        const text = el.dataset.text;
        send({ type: 'copy', text: text + '\n' });
        // Said on the thing pressed, without drawing the list again.
        el.classList.add('is-copied');
        const said = el.querySelector('.swatch-value');
        const was = said ? said.textContent : '';
        if (said) said.textContent = 'Copied';
        setTimeout(() => { el.classList.remove('is-copied'); if (said) said.textContent = was; }, 1200);
        break;
      }
      case 'openBoard': S.menu = ''; send({ type: 'openBoard', view: el.dataset.view || (S.tab === 'pages' ? 'pages' : S.tab) }); render(); break;
      case 'menu': S.menu = S.menu === el.dataset.menu ? '' : el.dataset.menu; S.boardQ = ''; render();
        if (S.menu === 'boards') setTimeout(() => { const i = document.getElementById('bq'); if (i) i.focus(); }, 0);
        break;
      case 'closeMenu': S.menu = ''; render(); break;
      case 'pickBoard': S.menu = ''; S.loading = true; S.pages = []; S.sections = []; S.system = null; S.mood = null; S.selected = '';
        send({ type: 'pickBoard', id: el.dataset.id }); render(); break;
      case 'newBoard': S.menu = ''; render(); send({ type: 'newBoard' }); break;
      case 'setUp': S.menu = ''; render(); send({ type: 'setUp', folder: el.dataset.folder }); break;
      case 'command': S.menu = ''; render(); send({ type: 'command', name: el.dataset.name }); break;
      case 'refresh': S.loading = true; send({ type: 'refresh' }); break;
      case 'addPictures': send({ type: 'addPictures' }); break;
    }
  });

  app.addEventListener('dblclick', ev => {
    const row = ev.target.closest('.frame');
    if (row && !ev.target.closest('.ib')) {
      const p = S.pages.find(x => x.id === row.dataset.id);
      if (p && p.file) send({ type: 'openFile', file: p.file });
    }
  });

  app.addEventListener('input', ev => {
    if (ev.target.id === 'q') { S.q = ev.target.value; render(); }
    if (ev.target.id === 'bq') { S.boardQ = ev.target.value; render(); }
  });

  // Up and down walk the list, Enter takes the board there, Escape shuts a menu.
  app.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && S.menu) { S.menu = ''; render(); return; }
    if (ev.target.id === 'q' && ev.key === 'ArrowDown') {
      const first = document.querySelector('.body [tabindex="0"]');
      if (first) { ev.preventDefault(); first.focus(); }
      return;
    }
    const row = ev.target.closest && ev.target.closest('.body [tabindex="0"]');
    if (!row) return;
    const rows = [...document.querySelectorAll('.body [tabindex="0"]')];
    const i = rows.indexOf(row);
    if (ev.key === 'ArrowDown' && rows[i + 1]) { ev.preventDefault(); rows[i + 1].focus(); }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); (rows[i - 1] || document.getElementById('q')).focus(); }
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); row.click(); }
  });

  // A picture that is not drawn yet shows the outline of a screen instead.
  app.addEventListener('error', ev => {
    const img = ev.target;
    if (img && img.tagName === 'IMG' && img.dataset.fallback) img.closest('.thumb').classList.add('is-blank');
  }, true);

  // A screen with no picture yet asks for one, but only once it is scrolled into view:
  // a picture is a real page load in a headless browser, and eighty of them for a list
  // nobody scrolled through is the machine's afternoon gone.
  let seen = null;
  let asking = new Set();
  let askSoon = null;
  function watchBlanks() {
    if (seen) seen.disconnect();
    if (S.tab !== 'pages' || !('IntersectionObserver' in window)) return;
    const root = document.querySelector('.body');
    seen = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const row = e.target.closest('.frame');
        if (row) asking.add(row.dataset.id);
        seen.unobserve(e.target);
      }
      clearTimeout(askSoon);
      askSoon = setTimeout(() => {
        if (asking.size) send({ type: 'wantPosters', ids: [...asking] });
        asking = new Set();
      }, 250);
    }, { root, rootMargin: '120px 0px' });
    document.querySelectorAll('.thumb.is-blank').forEach(t => seen.observe(t));
  }

  // ── dragging screens between sections ───────────────────────────────────

  let drag = null;   // { id, from }
  let line = null;
  let heldRender = false;

  const clearLine = () => {
    document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach(n =>
      n.classList.remove('drop-before', 'drop-after', 'drop-into'));
    line = null;
  };

  app.addEventListener('dragstart', ev => {
    const row = ev.target.closest && ev.target.closest('.frame');
    if (!row) return;
    drag = { id: row.dataset.id, from: row.dataset.section };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('application/x-designbook-frame', drag.id);
    requestAnimationFrame(() => row.classList.add('is-dragged'));
  });

  app.addEventListener('dragend', () => {
    drag = null; clearLine();
    document.querySelectorAll('.is-dragged').forEach(n => n.classList.remove('is-dragged'));
    if (heldRender) { heldRender = false; render(); }
  });

  app.addEventListener('dragover', ev => {
    if (drag) {
      const row = ev.target.closest('.frame');
      const head = ev.target.closest('.group-head');
      const empty = ev.target.closest('[data-drop-end]');
      if (!row && !head && !empty) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      clearLine();
      if (row && row.dataset.id !== drag.id) {
        const r = row.getBoundingClientRect();
        const before = ev.clientY < r.top + r.height / 2;
        row.classList.add(before ? 'drop-before' : 'drop-after');
        line = { section: row.dataset.section, row, before };
      } else if (head || empty) {
        const g = (head || empty).closest('.group');
        if (!g || g.dataset.section === undefined) return;
        g.classList.add('drop-into');
        line = { section: g.dataset.section, row: null, before: false };
      }
      return;
    }
    // Something from outside: Finder, the explorer, a browser.
    if (S.tab !== 'moodboard') return;
    ev.preventDefault();
    if (!S.dropping) { S.dropping = true; document.querySelector('.body')?.classList.add('is-dropping'); }
  });

  app.addEventListener('dragleave', ev => {
    if (!drag && S.dropping && !app.contains(ev.relatedTarget)) {
      S.dropping = false; document.querySelector('.body')?.classList.remove('is-dropping');
    }
  });

  app.addEventListener('drop', ev => {
    if (drag) {
      ev.preventDefault();
      const target = line;
      const page = drag.id;
      clearLine();
      if (!target || !target.section) return;
      // The frame it lands behind: the row above the line, or the start of the section.
      let after;
      if (target.row) {
        const group = S.sections.find(s => s.id === target.section);
        const order = (group ? group.frames : []).filter(id => id !== page);
        const at = order.indexOf(target.row.dataset.id);
        after = target.before ? (at > 0 ? order[at - 1] : 'start') : target.row.dataset.id;
      }
      // Moved here at once, so the list does not jump back while the board writes it.
      for (const s of S.sections) s.frames = s.frames.filter(id => id !== page);
      const into = S.sections.find(s => s.id === target.section);
      if (into) {
        if (after === undefined) into.frames.push(page);
        else if (after === 'start') into.frames.unshift(page);
        else into.frames.splice(into.frames.indexOf(after) + 1, 0, page);
      }
      drag = null;
      render();
      send({ type: 'moveFrame', page, section: target.section, after });
      return;
    }
    if (S.tab !== 'moodboard') return;
    ev.preventDefault();
    S.dropping = false;
    document.querySelector('.body')?.classList.remove('is-dropping');
    const dt = ev.dataTransfer;
    const uris = (dt.getData('application/vnd.code.uri-list') || dt.getData('text/uri-list') || '')
      .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
    if (uris.length) { send({ type: 'dropUris', uris }); return; }
    const files = [...(dt.files || [])];
    for (const file of files) {
      if (file.size > 60 * 1024 * 1024) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const data = String(reader.result).split(',')[1] || '';
        send({ type: 'dropFile', name: file.name, data });
      };
      reader.readAsDataURL(file);
    }
    const text = dt.getData('text/plain');
    if (!files.length && /^https?:\/\//.test(text || '')) send({ type: 'dropUris', uris: [text.trim()] });
  });

  // ── what the extension says ─────────────────────────────────────────────

  window.addEventListener('message', ev => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'empty') { Object.assign(S, { empty: true, boards: m.boards, setup: m.setup, board: null, loading: false }); render(); }
    if (m.type === 'board') {
      const changed = !S.board || S.board.id !== m.board.id;
      Object.assign(S, { empty: false, board: m.board, boards: m.boards, setup: m.setup, error: '' });
      if (changed) Object.assign(S, { loading: true, pages: [], sections: [], system: null, mood: null, selected: '' });
      render();
    }
    if (m.type === 'data') {
      Object.assign(S, {
        board: m.board, sections: m.sections, pages: m.pages, system: m.system, mood: m.mood,
        open: m.open, loading: false, error: ''
      });
      if (m.selected) S.selected = m.selected;
      // Not under a drag: drawing the list again would drop the row being carried.
      if (drag) heldRender = true;
      else render();
    }
    if (m.type === 'selected') {
      S.selected = m.id;
      document.querySelectorAll('.frame.is-on').forEach(n => n.classList.remove('is-on'));
      const row = m.id && [...document.querySelectorAll('.frame')].find(n => n.dataset.id === m.id);
      if (row) {
        row.classList.add('is-on');
        if (S.tab === 'pages') row.scrollIntoView({ block: 'nearest' });
      }
    }
    if (m.type === 'view' && ['pages', 'system', 'moodboard'].includes(m.view) && m.view !== S.tab) {
      S.tab = m.view; S.q = ''; keep(); render();
    }
    if (m.type === 'open') { S.open = !!m.open; }
    if (m.type === 'error') { S.error = m.text; S.loading = false; render(); }
  });

  render();
  send({ type: 'hello' });
})();
