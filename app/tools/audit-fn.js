// The look at a frame (or at one element and what is inside it), as one function that runs in
// the page: in the headless browser for a page on a project's dev server, and in the board's
// own iframe for a page on the board's origin. Nothing outside it may be used.

// Everything below runs inside the page.
export const AUDIT = function audit(frame, scope) {
  const issues = [];
  const seen = new Set();
  const add = (kind, severity, what, el, detail, probe) => {
    const key = kind + '|' + what + '|' + detail;
    if (seen.has(key)) {
      const had = probe !== undefined && issues.find(i => i.kind + '|' + i.what + '|' + i.detail === key);
      if (had && had.probes) had.probes.push(probe);
      return;
    }
    if (issues.length >= 24) return;
    seen.add(key);
    const r = el ? el.getBoundingClientRect() : null;
    const issue = {
      kind, severity, what, detail,
      where: el ? describe(el) : '',
      box: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null
    };
    if (probe !== undefined) issue.probes = [probe];
    issues.push(issue);
  };

  const describe = el => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };

  const words = el => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 56);

  // ── colour ──────────────────────────────────────────────────────────────
  //
  // Any colour the browser can compute, not only rgb(). A computed colour written in oklch
  // or color() stays in that form, and reading only rgb() turned such a ground into nothing
  // at all, so the check measured against whatever was further down. A one pixel canvas
  // turns anything the browser understands into numbers.
  const pen = (() => {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      return c.getContext('2d', { willReadFrequently: true });
    } catch (_) { return null; }
  })();
  const known = new Map();
  const rgb = value => {
    const v = String(value || '').trim();
    if (!v) return null;
    if (known.has(v)) return known.get(v);
    let out = null;
    const m = /^rgba?\(([^)]+)\)$/.exec(v);
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(n => (n.endsWith('%') ? parseFloat(n) / 100 : parseFloat(n)));
      out = { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    } else if (v === 'transparent') {
      out = { r: 0, g: 0, b: 0, a: 0 };
    } else if (pen && window.CSS && CSS.supports('color', v)) {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = '#000';
      pen.fillStyle = v;
      pen.fillRect(0, 0, 1, 1);
      const d = pen.getImageData(0, 0, 1, 1).data;
      out = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
    known.set(v, out);
    return out;
  };
  const over = (top, bottom) => {
    const a = top.a;
    return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
  };
  const lum = c => {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  // ── what is painted behind a piece of text ──────────────────────────────
  //
  // The ground is not the nearest ancestor's background-color. It is whatever the browser
  // paints under the words: a gradient (often from a custom property, which the computed
  // style has already resolved into stops), a photograph in a sibling layer, a wash
  // positioned over that photograph, a pseudo-element. So the browser is asked what is
  // under a few points of the text, in paint order, and each layer is read at that point.
  // A picture cannot be read from styles at all, and then nothing is claimed: a white
  // caption on a dark photograph was reported as 1.1:1 because the photograph was invisible
  // to the old walk up the tree.

  // A comma or space separated list, split only at the top level, so the commas inside
  // rgb() and inside a gradient stay where they are.
  const split = (s, sep) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of String(s)) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const isColour = t => !/^-?[\d.]/.test(t) && !!rgb(t);
  const angle = t => {
    const m = /^(-?[\d.]+)(deg|rad|grad|turn)$/.exec(t);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return m[2] === 'deg' ? n : m[2] === 'rad' ? n * 180 / Math.PI : m[2] === 'grad' ? n * 0.9 : n * 360;
  };
  // A length or percentage along a size, in pixels.
  const along = (t, size) => {
    const m = /^(-?[\d.]+)(px|%)?$/.exec(t);
    if (!m) return null;
    return m[2] === '%' ? parseFloat(m[1]) / 100 * size : parseFloat(m[1]);
  };
  const place = (tokens, w, h) => {
    const word = { left: 0, center: 0.5, right: 1, top: 0, bottom: 1 };
    let x = w / 2;
    let y = h / 2;
    const t = tokens.slice(0, 2);
    if (t.length === 1 && (t[0] === 'top' || t[0] === 'bottom')) { y = word[t[0]] * h; return { x, y }; }
    if (t[0] !== undefined) {
      if (t[0] === 'top' || t[0] === 'bottom') { y = word[t[0]] * h; if (t[1] in word) x = word[t[1]] * w; return { x, y }; }
      x = t[0] in word ? word[t[0]] * w : (along(t[0], w) ?? x);
    }
    if (t[1] !== undefined) y = t[1] in word ? word[t[1]] * h : (along(t[1], h) ?? y);
    return { x, y };
  };

  // A gradient read at one point of the box it paints, or null when its shape is not one
  // this understands, in which case it counts as a picture: unknown, and so not judged.
  const gradientAt = (layer, box, px, py) => {
    const m = /^(repeating-)?(linear|radial|conic)-gradient\(([\s\S]*)\)$/.exec(layer.trim());
    if (!m) return null;
    const [, repeat, kind, inner] = m;
    const args = split(inner, ',');
    let head = [];
    if (args.length && !split(args[0], ' ').some(isColour)) head = split(args.shift(), ' ');
    const w = Math.max(1, box.width);
    const h = Math.max(1, box.height);
    const x = px - box.left;
    const y = py - box.top;

    // Where the point is along the gradient, 0 at its start and 1 at its end, and how long
    // the gradient line is in pixels, so a stop written in px lands where it should.
    let t;
    let length;
    if (kind === 'linear') {
      let deg = 180;
      if (head[0] === 'to') {
        const to = head.slice(1).sort().join(' ');
        const fixed = { top: 0, right: 90, bottom: 180, left: 270 };
        if (to in fixed) deg = fixed[to];
        else {
          const sx = to.includes('right') ? 1 : -1;
          const sy = to.includes('bottom') ? 1 : -1;
          // A corner: the line runs perpendicular to the diagonal that does not touch it.
          deg = Math.atan2(sx * h, -sy * w) * 180 / Math.PI;
        }
      } else if (head.length) {
        const a = angle(head[0]);
        if (a === null) return null;
        deg = a;
      }
      const r = deg * Math.PI / 180;
      const sin = Math.sin(r);
      const cos = Math.cos(r);
      length = Math.abs(w * sin) + Math.abs(h * cos);
      t = ((x - w / 2) * sin - (y - h / 2) * cos) / length + 0.5;
    } else if (kind === 'radial') {
      const at = head.indexOf('at');
      const shape = at >= 0 ? head.slice(0, at) : head;
      const c = place(at >= 0 ? head.slice(at + 1) : [], w, h);
      const sides = [c.x, w - c.x, c.y, h - c.y].map(Math.abs);
      const lengths = shape.filter(s => /^-?[\d.]/.test(s));
      const circle = shape.includes('circle') || (lengths.length === 1 && !shape.includes('ellipse'));
      const size = shape.find(s => /side|corner/.test(s)) || 'farthest-corner';
      let rx;
      let ry;
      if (lengths.length) {
        rx = along(lengths[0], w);
        ry = lengths.length > 1 ? along(lengths[1], h) : rx;
      } else {
        const nx = Math.min(sides[0], sides[1]); const fx = Math.max(sides[0], sides[1]);
        const ny = Math.min(sides[2], sides[3]); const fy = Math.max(sides[2], sides[3]);
        if (circle) {
          rx = size === 'closest-side' ? Math.min(nx, ny)
            : size === 'farthest-side' ? Math.max(fx, fy)
            : size === 'closest-corner' ? Math.hypot(nx, ny)
            : Math.hypot(fx, fy);
          ry = rx;
        } else if (size === 'closest-side') { rx = nx; ry = ny; }
        else if (size === 'farthest-side') { rx = fx; ry = fy; }
        else if (size === 'closest-corner') { rx = nx * Math.SQRT2; ry = ny * Math.SQRT2; }
        else { rx = fx * Math.SQRT2; ry = fy * Math.SQRT2; }
      }
      if (!(rx > 0) || !(ry > 0)) return null;
      length = rx;
      t = Math.hypot((x - c.x) / rx, (y - c.y) / ry);
    } else {
      const from = head.indexOf('from');
      const at = head.indexOf('at');
      const start = from >= 0 ? angle(head[from + 1]) || 0 : 0;
      const c = place(at >= 0 ? head.slice(at + 1) : [], w, h);
      const a = Math.atan2(x - c.x, -(y - c.y)) * 180 / Math.PI;
      length = 360;
      t = (((a - start) % 360) + 360) % 360 / 360;
    }

    // The stops, with the positions the spec gives the ones that have none.
    const stops = [];
    for (const arg of args) {
      const parts = split(arg, ' ');
      const col = parts.find(isColour);
      if (!col) continue;                  // a bare hint, which only bends the curve
      const at = parts.filter(p => p !== col).map(p => {
        if (kind === 'conic') { const a = angle(p); if (a !== null) return a / 360; }
        const v = along(p, length);
        return v === null ? null : v / length;
      }).filter(v => v !== null);
      const c = rgb(col);
      if (!at.length) stops.push({ c, at: null });
      for (const p of at) stops.push({ c, at: p });
    }
    if (!stops.length) return null;
    if (stops[0].at === null) stops[0].at = 0;
    if (stops[stops.length - 1].at === null) stops[stops.length - 1].at = 1;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].at === null) {
        let j = i;
        while (stops[j].at === null) j++;
        const a = stops[i - 1].at;
        const b = stops[j].at;
        for (let k = i; k < j; k++) stops[k].at = a + (b - a) * (k - i + 1) / (j - i + 1);
      }
      stops[i].at = Math.max(stops[i].at, stops[i - 1].at);
    }
    if (repeat) {
      const a = stops[0].at;
      const span = stops[stops.length - 1].at - a;
      if (span > 0) t = a + ((((t - a) % span) + span) % span);
    }
    if (t <= stops[0].at) return stops[0].c;
    if (t >= stops[stops.length - 1].at) return stops[stops.length - 1].c;
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1];
      const b = stops[i];
      if (t > b.at) continue;
      const f = b.at === a.at ? 1 : (t - a.at) / (b.at - a.at);
      // Mixed with alpha premultiplied, the way the browser does it, so a fade to
      // transparent does not pass through grey.
      const al = a.c.a + (b.c.a - a.c.a) * f;
      if (al <= 0) return { r: 0, g: 0, b: 0, a: 0 };
      const mix = k => (a.c[k] * a.c.a + (b.c[k] * b.c.a - a.c[k] * a.c.a) * f) / al;
      return { r: mix('r'), g: mix('g'), b: mix('b'), a: al };
    }
    return stops[stops.length - 1].c;
  };

  const PICTURE = { picture: true };
  const fade = new Map();
  // How see-through a box is once every opacity above it in the tree is counted.
  const opacityOf = node => {
    if (!node || node.nodeType !== 1) return 1;
    if (fade.has(node)) return fade.get(node);
    const own = Number(getComputedStyle(node).opacity);
    const v = (Number.isFinite(own) ? own : 1) * opacityOf(node.parentElement);
    fade.set(node, v);
    return v;
  };
  const MEDIA = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'PICTURE']);

  // A box's own paint at one point, topmost first: its pseudo-elements, its background
  // images, its background colour. A url() or anything that is not a plain gradient is a
  // picture.
  const paintOf = (node, box, x, y, style) => {
    const out = [];
    const fadeBy = opacityOf(node);
    const backgrounds = (s, b) => {
      const list = [];
      if (s.backgroundImage && s.backgroundImage !== 'none') {
        for (const layer of split(s.backgroundImage, ',')) {
          const c = /gradient\(/.test(layer) ? gradientAt(layer, b, x, y) : null;
          list.push(c ? { ...c, a: c.a * fadeBy } : PICTURE);
        }
      }
      const bg = rgb(s.backgroundColor);
      if (bg && bg.a > 0) list.push({ ...bg, a: bg.a * fadeBy });
      return list;
    };
    // A pseudo-element counts only when it is positioned over most of the box: a wash or
    // an overlay. A small one is a dot or a rule somewhere else in the box, and where it is
    // cannot be read, so it is left out rather than guessed under the words.
    const positioned = /^(relative|absolute|fixed|sticky)$/.test(style.position);
    for (const which of ['::after', '::before']) {
      const s = getComputedStyle(node, which);
      if (!s || s.content === 'none' || s.content === 'normal' || s.display === 'none' || s.visibility === 'hidden') continue;
      if (!/^(absolute|fixed)$/.test(s.position) || (s.position === 'absolute' && !positioned)) continue;
      const pw = parseFloat(s.width);
      const ph = parseFloat(s.height);
      if (!(pw >= box.width * 0.5 && ph >= box.height * 0.5)) continue;
      const left = s.position === 'fixed' ? 0 : box.left + (parseFloat(style.borderLeftWidth) || 0);
      const top = s.position === 'fixed' ? 0 : box.top + (parseFloat(style.borderTopWidth) || 0);
      const pb = { left: left + (parseFloat(s.left) || 0), top: top + (parseFloat(s.top) || 0), width: pw, height: ph };
      if (x < pb.left || x > pb.left + pb.width || y < pb.top || y > pb.top + pb.height) continue;
      const z = parseFloat(s.zIndex);
      if (z < 0) continue;                 // painted under the box's own background
      out.push(...backgrounds(s, pb));
    }
    out.push(...backgrounds(style, box));
    return out;
  };

  // Layers, topmost first, into the colour they make together, or PICTURE.
  const flatten = layers => {
    let base = { r: 255, g: 255, b: 255, a: 1 };
    const stack = [];
    for (const l of layers) {
      if (l.picture) return PICTURE;
      stack.push(l);
      if (l.a >= 0.995) break;
    }
    for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
    return base;
  };

  // The ground under one point of the text, from what the browser says is there.
  const groundAt = (el, x, y) => {
    const hits = document.elementsFromPoint(x, y);
    const at = hits.indexOf(el);
    if (at < 0) return null;
    const layers = [];
    for (let k = at; k < hits.length; k++) {
      const node = hits[k];
      if (k > at && el.contains(node)) continue;
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || opacityOf(node) < 0.04) continue;
      if (k > at && (MEDIA.has(node.tagName) || (node instanceof SVGElement && node.tagName.toLowerCase() === 'svg'))) {
        layers.push(PICTURE);
        break;
      }
      const own = paintOf(node, node.getBoundingClientRect(), x, y, style);
      layers.push(...own);
      if (own.some(l => l.picture || l.a >= 0.995)) break;
    }
    return flatten(layers);
  };

  // The same without asking the browser, for a point it cannot answer for: the text's own
  // box and each box it sits in.
  const groundUp = (el, x, y) => {
    const layers = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const own = paintOf(node, node.getBoundingClientRect(), x, y, getComputedStyle(node));
      layers.push(...own);
      if (own.some(l => l.picture || l.a >= 0.995)) break;
    }
    return flatten(layers);
  };

  // Where the words themselves are: the line boxes of the element's own text, which is not
  // its whole box. A few points along each of up to three lines.
  const pointsOf = el => {
    const rects = [];
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width > 0.5 && r.height > 0.5) rects.push(r);
    }
    if (!rects.length) rects.push(el.getBoundingClientRect());
    const lines = rects.length <= 3 ? rects : [rects[0], rects[Math.floor(rects.length / 2)], rects[rects.length - 1]];
    const pts = [];
    for (const r of lines) for (const f of [0.1, 0.5, 0.9]) pts.push([r.left + r.width * f, r.top + r.height / 2]);
    return { pts, rects };
  };

  // Everything that scrolls around the element, and the page, as it is now, so a look
  // that had to bring the element into view can put the page back. On the board this runs
  // in the frame somebody is looking at, and it must not move under them.
  const scrolls = el => {
    const kept = [];
    const root = document.scrollingElement || document.documentElement;
    for (let n = el.parentElement; n; n = n.parentElement) {
      if (n !== root && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) kept.push([n, n.scrollTop, n.scrollLeft]);
    }
    kept.push([root, root.scrollTop, root.scrollLeft]);
    return () => {
      for (const [n, top, left] of kept) n.scrollTo({ top, left, behavior: 'instant' });
    };
  };

  // The ground behind an element's own words: the colours it is at the points measured,
  // and whether any of them is a picture.
  const groundOf = el => {
    let { pts } = pointsOf(el);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const inside = ([x, y]) => x >= 0 && y >= 0 && x < vw && y < vh;
    let restore = null;
    if (!pts.every(inside)) {
      restore = scrolls(el);
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      pts = pointsOf(el).pts;
    }
    try {
      const colours = [];
      let picture = false;
      for (const [x, y] of pts) {
        const g = (inside([x, y]) && groundAt(el, x, y)) || groundUp(el, x, y);
        if (g.picture) picture = true;
        else colours.push(g);
      }
      return { colours, picture };
    } finally {
      if (restore) restore();
    }
  };

  // The probes the pixel pass reads: each finding about contrast keeps the element it was
  // about, so the same text can be measured again from what the browser actually painted.
  const probes = [];
  try { window.__dbProbe = probes; } catch (_) {}

  // Hit testing skips anything that takes no pointer, and a wash laid over a photograph
  // is usually exactly that. For the length of this look every box takes the pointer.
  let pointerSheet = null;
  try {
    pointerSheet = document.createElement('style');
    pointerSheet.textContent = '*,*::before,*::after{pointer-events:auto!important}';
    (document.head || document.documentElement).appendChild(pointerSheet);
  } catch (_) { pointerSheet = null; }

  // ── what the words say ──────────────────────────────────────────────────
  //
  // A shape that runs off the edge is a decision somebody made. A sentence nobody can
  // read, a dash we do not use, a line of filler left in, a claim that would have to be
  // defended: those are mistakes, and they are what this looks for.

  const FILLER = /\b(lorem ipsum|dolor sit amet|placeholder|your text here|sample text|tbd|todo|fixme|xxx+|coming soon\.{3})\b/i;
  const CLAIM = /(\b(no\.?\s?1|#1|number one|the best|world'?s (best|first|largest)|guaranteed|100% (safe|secure|accurate)|fastest|cheapest|unlimited)\b)/i;
  const LEGAL = /\b(free forever|no risk|money back guarantee|clinically proven|certified by|patented)\b/i;

  const visible = el => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // One element and what is inside it, or the whole page.
  const all = scope ? [scope, ...scope.querySelectorAll('*')] : [...document.body.querySelectorAll('*')];
  try {
    for (const el of all) {
      if (!visible(el)) continue;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      const drawn = el instanceof SVGElement && el.getScreenCTM ? el.getScreenCTM() : null;
      const size = (parseFloat(style.fontSize) || 16) * (drawn ? Math.hypot(drawn.a, drawn.b) || 1 : 1);

      if (own) {
        const text = words(el);
        // The fill wins over the colour when it is set: that is what paints the glyphs.
        // Words in an SVG are painted by `fill` and nothing else, and are drawn at the size the
        // picture was scaled to rather than the size that was written.
        const fill = rgb(drawn ? style.fill : style.webkitTextFillColor);
        const base = fill || rgb(style.color);
        const ink = base ? { ...base, a: base.a * opacityOf(el) } : null;
        if (ink && ink.a > 0.1) {
          const ground = groundOf(el);
          const big = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
          const need = big ? 3 : 4.5;
          // The worst point under the words: a gradient is judged where it is lightest
          // under dark text, or darkest under light text, not at its average.
          let got = Infinity;
          for (const bg of ground.colours) got = Math.min(got, ratio(ink.a < 1 ? over(ink, bg) : ink, bg));
          const probe = probes.push({ el, ink, need, text }) - 1;
          if (got < need) {
            add('cannot be read', got < need - 1.5 ? 'bad' : 'warn', text, el,
                `${got.toFixed(1)}:1 against what is behind it, ${need}:1 is the floor`, probe);
          } else if (ground.picture) {
            // Not a failure: what is behind it is a photograph or something else the styles
            // cannot say the colour of. The pixel pass, where it runs, measures it for real.
            add('could not measure', 'note', text, el, 'text over a picture, so its contrast is not known from the styles', probe);
          }
        }
        // 10 is what iOS sets the words of a tab bar in.
        if (Math.round(size) < (frame.touch ? 10 : 11)) add('too small to read', 'warn', text, el, `${size.toFixed(0)}px`);

        const raw = el.textContent || '';
        if (/\u2014/.test(raw)) add('em dash', 'bad', text, el, 'we do not use them; a comma or a full stop');
        if (/\s\u2013\s/.test(raw)) add('en dash as a pause', 'warn', text, el, 'an en dash is for ranges, not for a pause');
        const filler = FILLER.exec(raw);
        if (filler) add('filler left in', 'bad', text, el, `"${filler[0]}"`);
        const claim = CLAIM.exec(raw);
        if (claim) add('a claim to stand behind', 'warn', text, el, `"${claim[0]}" needs to be true and provable`);
        const legal = LEGAL.exec(raw);
        if (legal) add('a promise with legal weight', 'warn', text, el, `"${legal[0]}"`);

        // Text clipped by its own box: the sentence is there but nobody can finish it.
        if (style.overflow !== 'visible' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
          add('text cut short', 'warn', text, el, `${el.scrollWidth - el.clientWidth}px of it is hidden`);
        }
        // Text past the right edge is a mistake; a shape past it is a decision. Text below
        // the bottom is not reported here: a page longer than its frame is one fact, said
        // once at the end, not once per line of the footer.
        // A row that scrolls sideways is meant to run off the side.
        let slides = false;
        for (let p = el.parentElement; p && !slides; p = p.parentElement) slides = p !== document.documentElement && p !== document.body && /auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 2;
        if (!slides && Math.round(r.right - frame.width) > 2 && r.width < frame.width) {
          add('text past the edge', 'bad', text, el, `${Math.round(r.right - frame.width)}px outside the frame`);
        }
      }

      if (el.tagName === 'IMG' && el.complete && el.naturalWidth === 0) {
        add('a picture did not load', 'bad', el.getAttribute('src') || '', el, 'the file is missing or the path is wrong');
      }

      if (frame.touch && (el.tagName === 'A' || el.tagName === 'BUTTON') && r.height && r.height < 44) {
        add('hard to tap', 'warn', words(el) || describe(el), el, `${Math.round(r.height)}px tall, 44 is the floor`);
      }

      // What is worth saying about a single element, and not worth saying about eighty.
      if (scope) {
        const tappable = el.tagName === 'A' || el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tagName === 'SELECT'
          || el.getAttribute('role') === 'button' || el.hasAttribute('onclick');
        if (tappable && (r.width < 24 || r.height < 24) && r.width && r.height && !(frame.touch && r.height < 44)) {
          add('too small to hit', 'warn', words(el) || describe(el), el, `${Math.round(r.width)} x ${Math.round(r.height)}px, 24 is the floor`);
        }
        if (el.tagName === 'IMG') {
          if (!el.hasAttribute('alt')) add('picture has no alt text', 'warn', el.getAttribute('src') || describe(el), el, 'a screen reader says nothing for it');
          if (el.complete && el.naturalWidth > 0 && r.width > el.naturalWidth * 1.15) {
            add('picture is blurry', 'warn', el.getAttribute('src') || describe(el), el,
                `drawn ${Math.round(r.width)}px wide, the file is ${el.naturalWidth}px`);
          }
        }
        if (Math.round(r.right - frame.width) > 2 && r.width <= frame.width * 1.5) {
          add('past the edge', 'bad', words(el) || describe(el), el, `${Math.round(r.right - frame.width)}px outside the frame`);
        }
        const parent = el.parentElement;
        if (el !== scope && parent && getComputedStyle(parent).overflow !== 'visible') {
          const p = parent.getBoundingClientRect();
          if (r.right > p.right + 2 || r.bottom > p.bottom + 2 || r.left < p.left - 2 || r.top < p.top - 2) {
            add('cut off by its parent', 'warn', words(el) || describe(el), el, `${describe(parent)} hides the part of it outside its box`);
          }
        }
        if (own && size >= 12) {
          const lines = Math.round(r.height / (parseFloat(style.lineHeight) || size * 1.2));
          const chars = (el.textContent || '').length;
          if (lines >= 1 && chars / Math.max(1, lines) > 95) {
            add('lines too long to read', 'warn', words(el), el, `about ${Math.round(chars / lines)} characters a line, 45 to 90 reads well`);
          }
        }
      }
    }
  } finally {
    if (pointerSheet) pointerSheet.remove();
  }

  // A year that has gone by, next to a copyright line.
  const year = new Date().getFullYear();
  const body = document.body.innerText || '';
  const old = scope ? null : /(?:©|\(c\)|copyright)[^\n]{0,24}?((?:19|20)\d{2})/i.exec(body);
  if (old && Number(old[1]) < year) {
    add('last year', 'warn', old[0].trim(), null, `it says ${old[1]}, this is ${year}`);
  }

  // Wider than the frame is a mistake on a screen, on any device: it is a horizontal
  // scrollbar for whoever is looking, or, when the page hides it, something cut off at the
  // side that they will never know was there. Taller is what a screen is for, so nothing is
  // said about it. A poster is the other way about: cropped on purpose, so what runs past
  // its edge is a decision, and what runs past its bottom is the only thing worth saying.
  if (!scope && frame.screen) {
    const root = document.documentElement;
    const limit = root.clientWidth;
    const mode = getComputedStyle(root).overflowX !== 'visible'
      ? getComputedStyle(root).overflowX
      : getComputedStyle(document.body).overflowX;
    const wide = Math.round(Math.max(root.scrollWidth, document.body.scrollWidth) - limit);
    if (wide > 2) {
      // What is wider. Anything whose right edge is past the frame, unless something
      // around it clips it inside the frame; and of those, only the ones whose own parent
      // is not past the edge too, because a wide box takes everything in it with it and the
      // box is the thing to fix.
      const out = new Map();
      for (const el of all) {
        if (getComputedStyle(el).position === 'fixed') continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.right <= limit + 1) continue;
        let held = false;
        for (let up = el.parentElement; up && up !== document.body && up !== root; up = up.parentElement) {
          if (getComputedStyle(up).overflowX !== 'visible' && up.getBoundingClientRect().right <= limit + 1) { held = true; break; }
        }
        if (!held) out.set(el, Math.round(box.right - limit));
      }
      const origins = [...out.entries()]
        .filter(([el]) => !out.has(el.parentElement))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([el, by]) => `${describe(el)} by ${by}px`);
      const hidden = mode === 'hidden' || mode === 'clip';
      add(hidden ? 'cut off at the side' : 'scrolls sideways', hidden ? 'warn' : 'bad', 'the page', null,
          `${wide}px wider than the frame${origins.length ? `: ${origins.join(', ')}` : ''}`);
    }
  } else if (!scope) {
    const tall = Math.round(document.documentElement.scrollHeight - frame.height);
    if (tall > 4) {
      add('longer than its frame', 'warn', 'the page', null,
          `${tall}px of it is below the bottom edge and is cropped`);
    }
  }

  if (!scope && body.trim().length < 3) add('nothing in it', 'warn', 'the frame', null, 'no words at all');

  // The same fault in eight places is one fault. Said once, with what it happened to,
  // so the list is something a person can read and act on.
  const folded = [];
  const by = new Map();
  for (const i of issues) {
    const key = i.kind + '|' + i.detail;
    const had = by.get(key);
    if (!had) {
      const copy = { ...i, count: 1, also: [] };
      by.set(key, copy);
      folded.push(copy);
      continue;
    }
    had.count += 1;
    if (i.probes) had.probes = (had.probes || []).concat(i.probes);
    if (had.also.length < 3 && i.what && i.what !== had.what) had.also.push(i.what);
  }
  return folded;
};


// ── measured from the pixels ──────────────────────────────────────────────
//
// What the styles say is behind a line of text is a model of the page; what the browser
// painted there is the page. Where a headless page can be photographed (a frame's check,
// an element's audit), each contrast finding is measured again from the pixels: the words
// are made transparent for one picture of exactly where they sit, and the ink is set
// against every pixel of what is left. That settles the cases the styles cannot, a caption
// on a photograph above all, and overrules the model wherever the two disagree.

// Runs in the page: hides the probed element's words (`on`), or shows them again, and
// says where they are. The picture is taken between the two calls.
export const PROBE = function probe(n, on) {
  const p = window.__dbProbe && window.__dbProbe[n];
  if (!p || !p.el || !p.el.isConnected) return null;
  const el = p.el;
  if (!on) {
    el.removeAttribute('data-db-probe');
    const sheet = document.getElementById('__db_probe');
    if (sheet) sheet.remove();
    if (p.restore) { p.restore(); p.restore = null; }
    return { ok: true };
  }
  // Brought into view first: a screen that scrolls inside its device draws nothing of
  // what is below its fold, so a picture of that place would be of something else.
  const root = document.scrollingElement || document.documentElement;
  const kept = [];
  for (let s = el.parentElement; s; s = s.parentElement) {
    if (s !== root && (s.scrollHeight > s.clientHeight || s.scrollWidth > s.clientWidth)) kept.push([s, s.scrollTop, s.scrollLeft]);
  }
  kept.push([root, root.scrollTop, root.scrollLeft]);
  p.restore = () => { for (const [s, top, left] of kept) s.scrollTo({ top, left, behavior: 'instant' }); };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });

  if (!document.getElementById('__db_probe')) {
    const sheet = document.createElement('style');
    sheet.id = '__db_probe';
    // Only the paint of the words goes: nothing here may move a box.
    sheet.textContent = '[data-db-probe]{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;-webkit-text-stroke-width:0!important;text-decoration-color:transparent!important;caret-color:transparent!important;transition:none!important}'
      + 'svg [data-db-probe]{fill:transparent!important;stroke:transparent!important}'
      + '[data-db-probe] *{visibility:hidden!important;transition:none!important}';
    (document.head || document.documentElement).appendChild(sheet);
  }
  el.setAttribute('data-db-probe', '1');

  // Where the words are: the line boxes of the element's own text, not its whole box,
  // which can hold an icon or a lot of padding that is not under any word.
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const t of el.childNodes) {
    if (t.nodeType !== 3 || !t.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    for (const r of range.getClientRects()) {
      if (r.width < 0.5 || r.height < 0.5) continue;
      x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
    }
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  x1 = Math.min(window.innerWidth, x1); y1 = Math.min(window.innerHeight, y1);
  if (!(x1 - x0 >= 2 && y1 - y0 >= 2)) return { none: true };
  return {
    x: x0 + window.scrollX, y: y0 + window.scrollY, w: x1 - x0, h: y1 - y0,
    ink: p.ink, need: p.need, text: p.text, where: el.tagName.toLowerCase()
  };
};

// Runs in the page: the contrast of the ink against the picture of what was behind it.
// The worst few percent of pixels decide, so a gradient is judged where it is worst under
// the words, while a stray edge pixel at the border of the picture does not.
export const PIXELS = function pixels(src, ink) {
  return new Promise(done => {
    const img = new Image();
    img.onerror = () => done(null);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const lum = (r, gr, b) => 0.2126 * f(r) + 0.7152 * f(gr) + 0.0722 * f(b);
      const got = [];
      const step = Math.max(1, Math.floor(d.length / 4 / 6000));
      for (let i = 0; i < d.length; i += 4 * step) {
        const r = d[i]; const gr = d[i + 1]; const b = d[i + 2];
        const a = ink.a;
        const ir = ink.r * a + r * (1 - a); const ig = ink.g * a + gr * (1 - a); const ib = ink.b * a + b * (1 - a);
        const l1 = lum(ir, ig, ib); const l2 = lum(r, gr, b);
        got.push((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
      }
      if (!got.length) return done(null);
      got.sort((x, y) => x - y);
      done({ worst: got[Math.floor(got.length * 0.05)], least: got[0], n: got.length });
    };
    img.src = src;
  });
};

// Runs here, with a puppeteer page the audit has just run in: every contrast finding
// measured again from the pixels. A finding the pixels clear is dropped, one they confirm
// says the measured number, and text over a picture that the styles could not judge
// becomes a real finding or nothing. What could not be photographed is left as it was.
export async function refine(page, issues, { most = 40 } = {}) {
  if (!Array.isArray(issues) || !issues.some(i => i.probes && i.probes.length)) {
    return Array.isArray(issues) ? issues.map(({ probes, ...rest }) => rest) : issues;
  }
  let left = most;
  const measured = [];
  const kept = [];
  for (const issue of issues) {
    const { probes, ...rest } = issue;
    if (!probes || !probes.length) { kept.push(rest); continue; }
    let unsure = false;
    for (const n of probes.slice(0, 12)) {
      if (left-- <= 0) { unsure = true; break; }
      let box = null;
      let shot = null;
      try {
        box = await page.evaluate(PROBE, n, true);
        if (box && !box.none) {
          shot = await page.screenshot({
            type: 'png', encoding: 'base64', captureBeyondViewport: false,
            clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 1 }
          });
        }
      } catch (_) {
        shot = null;
      } finally {
        await page.evaluate(PROBE, n, false).catch(() => {});
      }
      if (!box || box.none || !shot) { unsure = true; continue; }
      const px = await page.evaluate(PIXELS, 'data:image/png;base64,' + shot, box.ink).catch(() => null);
      if (!px) { unsure = true; continue; }
      if (px.worst < box.need) {
        measured.push({
          kind: 'cannot be read',
          severity: px.worst < box.need - 1.5 ? 'bad' : 'warn',
          what: box.text,
          detail: `${px.worst.toFixed(1)}:1 measured in the pixels behind it, ${box.need}:1 is the floor`,
          where: rest.where,
          box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }
        });
      }
    }
    // Some of it could not be measured: the finding stays as the styles saw it, since
    // nothing better is known about the part that was not.
    if (unsure) kept.push(rest);
  }
  // Folded the way the audit folds, so one fault in eight places is still one line.
  const by = new Map();
  for (const m of measured) {
    const key = m.kind + '|' + m.detail;
    const had = by.get(key);
    if (!had) { const copy = { ...m, count: 1, also: [] }; by.set(key, copy); kept.push(copy); continue; }
    had.count += 1;
    if (had.also.length < 3 && m.what && m.what !== had.what) had.also.push(m.what);
  }
  return kept;
}
