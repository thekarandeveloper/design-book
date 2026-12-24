// Whether a page keeps to the project's design system, and to the board's targets.
//
// Runs inside the drawn page, like the rest of the check, so it is given everything it needs
// and closes over nothing. What it reads is what is on the screen: a hex typed into a page
// and a hex that happens to equal a token look the same in the source and only one of them
// is a mistake.

export const SYSTEM = ({ allowed = [], targets = {}, width, height }) => {
  const issues = [];
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  pen.canvas.width = pen.canvas.height = 1;
  const rgb = value => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#010203';
    pen.fillStyle = value;
    if (pen.fillStyle === '#010203' && !/^#010203$/i.test(value)) return null;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return a < 250 ? null : [r, g, b];
  };
  const hex = c => '#' + c.map(n => n.toString(16).padStart(2, '0')).join('');

  // Every colour the page's own stylesheets name on the root, resolved by the browser, and
  // the ones the project's code types in place. White and black belong to everybody.
  const names = new Set();
  const collect = rules => {
    for (const rule of rules || []) {
      if (rule.style && /:root|:host|^html|data-phase|data-scheme/.test(rule.selectorText || '')) {
        for (const p of rule.style) if (p.startsWith('--')) names.add(p);
      }
      if (rule.cssRules) collect(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) { try { collect(sheet.cssRules); } catch (_) {} }
  const known = [[255, 255, 255], [0, 0, 0]];
  const probe = document.createElement('i');
  probe.style.display = 'none';
  document.body.appendChild(probe);
  for (const name of names) {
    probe.style.color = 'rgb(1, 2, 3)';
    probe.style.color = `var(${name})`;
    const c = rgb(getComputedStyle(probe).color);
    if (c) known.push(c);
  }
  probe.remove();
  for (const a of allowed) { const c = rgb(a); if (c) known.push(c); }
  const near = c => known.some(k => Math.abs(k[0] - c[0]) + Math.abs(k[1] - c[1]) + Math.abs(k[2] - c[2]) <= 6);

  const fonts = new Set();
  const root = getComputedStyle(document.documentElement);
  for (const f of ['--db-font', '--db-font-display', '--db-font-mono']) {
    for (const name of (root.getPropertyValue(f) || '').split(',')) fonts.add(name.trim().replace(/^["']|["']$/g, '').toLowerCase());
  }

  const describe = el => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '');
  const colours = new Map();
  const faces = new Map();
  let filled = 0;
  let moving = 0;
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const see = (map, key, el, what) => {
    const had = map.get(key);
    if (had) had.n++; else map.set(key, { n: 1, el, what });
  };
  const primary = rgb(root.getPropertyValue('--db-primary').trim() || 'transparent');
  for (const el of document.body.querySelectorAll('*')) {
    // The device drawn round the screen is the board's, not the design's.
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    if (/^(IMG|SCRIPT|STYLE|VIDEO|CANVAS|ASTRO-DEV-TOOLBAR)$/.test(el.tagName) || /\bdb-(punch|chrome|shot|btn)/.test(String(el.className))) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.opacity === '0') continue;
    if (s.animationName !== 'none') moving++;
    const words = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    // A mix is written from tokens, and the browser says so by answering `color(srgb ...)`.
    const paints = [['background', s.backgroundColor], ...(words ? [['text', s.color]] : []), ...(parseFloat(s.borderTopWidth) ? [['border', s.borderTopColor]] : [])];
    for (const [what, value] of paints) {
      if (!/^rgb/.test(value)) continue;
      const c = rgb(value);
      if (c && !near(c)) see(colours, hex(c), el, what);
    }
    if (words) {
      const first = s.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
      if (!fonts.has(first.toLowerCase()) && !/^(-apple-system|system-ui|ui-|blinkmac|sans-serif|monospace|sf )/i.test(first)) see(faces, first, el, 'text');
    }
    if (primary && /^(BUTTON|A)$/.test(el.tagName) && r.top < height && r.width > 60 && r.height >= 32) {
      const c = rgb(s.backgroundColor);
      if (c && hex(c) === hex(primary)) filled++;
    }
  }
  const add = (kind, what, detail, el) => issues.push({ kind, severity: 'warn', what, detail, where: el ? describe(el) : '', box: el ? box(el) : null });
  [...colours].sort((a, b) => b[1].n - a[1].n).slice(0, 5).forEach(([value, at]) =>
    add('not in the design system', value, `${at.what} on ${at.n} ${at.n === 1 ? 'element' : 'elements'}; use one of the project's colours`, at.el));
  [...faces].slice(0, 2).forEach(([name, at]) => add('not in the design system', name, 'a face this project does not use', at.el));

  const wants = targets.priorities || [];
  if (targets.motion === 'none' && moving) add('against the targets', 'motion', `${moving} moving, and the target is none`);
  if (targets.motion === 'rich' && !moving) add('against the targets', 'motion', 'nothing moves, and the target is rich');
  if ((targets.goal === 'marketing' || targets.goal === 'sell' || wants.includes('conversion')) && document.querySelector('button, a')) {
    if (!filled) add('against the targets', 'the first screenful', 'no filled button in it');
    if (filled > 2) add('against the targets', 'the first screenful', `${filled} filled buttons compete in it`);
  }
  if (targets.action && !document.body.innerText.toLowerCase().includes(targets.action.toLowerCase().replace(/[.!]$/, ''))) {
    add('against the targets', 'the one action', `"${targets.action}" is not on this page`);
  }
  return issues;
};
