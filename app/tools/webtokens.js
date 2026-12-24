// A web project's design system, as the variables the kit reads.
//
// The kit draws with `--db-primary` and `--db-text`; a web project says `--primary`,
// `--color-ink`, `--brand` or whatever its author liked. Nothing joined the two, so every
// kit component on a web board came out in the kit's own fallback blue, and an agent that
// saw that wrote its own markup and its own colours instead. This is the join: the
// project's stylesheets are read, each of the kit's roles takes the value the project
// already uses for it, and what a project does not declare is worked out from what it does
// rather than left to a blue that belongs to nobody.
//
// The project's own names go out as well, so `var(--primary)` in a page is the project's
// value with nothing imported. They sit in a cascade layer: a page that declares the same
// name for itself always wins over it.

import fs from 'node:fs';
import path from 'node:path';
import { walkProject, isBuilt } from './project.js';

// ── reading ─────────────────────────────────────────────────────────────────

const LIGHT = /^(:root|:host|html|body|@theme\b.*|:root\s*,\s*:host|\[data-(theme|scheme|mode)=["']?light["']?\]|\.light|:root\s*,\s*\.light)$/i;
const DARK = /(\.dark\b|\[data-(theme|scheme|mode|color-scheme)=["']?dark["']?\])/i;
const DARK_QUERY = /prefers-color-scheme\s*:\s*dark/i;

// Every custom property, with the scheme it belongs to. Walked with a stack rather than
// matched: `:root` inside `@media (prefers-color-scheme: dark)` is the dark theme, and a
// reader that forgets the query takes the dark value for the light one.
export function readSheet(text) {
  const css = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const stack = [];
  let start = 0;
  let quote = '';
  let round = 0;
  const declare = raw => {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(raw);
    if (!m || !stack.length) return;
    const dark = stack.some(s => DARK_QUERY.test(s) || DARK.test(s));
    // Inside a rule for one component (`.card { --x }`) a name is that component's own.
    const own = [...stack].reverse().find(s => !/^@(media|supports|layer|container)\b/.test(s)) || '';
    const names = own.split(',').map(s => s.trim());
    const root = names.some(s => LIGHT.test(s) || LIGHT.test(s.replace(DARK, '').trim() || ':root')) || LIGHT.test(own);
    if (!root && !(dark && names.some(s => DARK.test(s) && !/\s[.#\w]/.test(s.replace(/^(html|body|:root)\s*/i, ''))))) return;
    out.push({ name: m[1], value: m[2].replace(/\s+/g, ' ').replace(/\s*!important$/, ''), dark });
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (quote) { if (c === quote && css[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') round++;
    else if (c === ')') round = Math.max(0, round - 1);
    else if (round) continue;
    else if (c === '{') { stack.push(css.slice(start, i).trim().replace(/\s+/g, ' ')); start = i + 1; }
    else if (c === '}') { declare(css.slice(start, i)); stack.pop(); start = i + 1; }
    else if (c === ';') { declare(css.slice(start, i)); start = i + 1; }
  }
  return out;
}

// ── colours ─────────────────────────────────────────────────────────────────

const clamp = n => Math.max(0, Math.min(1, n));
const num = (s, whole = 1) => (/%$/.test(s) ? parseFloat(s) / 100 * whole : parseFloat(s));

// Red, green, blue and alpha from 0 to 1, or null for something that is not a flat colour.
export function parseColour(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'white') return [1, 1, 1, 1];
  if (v === 'black') return [0, 0, 0, 1];
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const at = i => parseInt(h.slice(i, i + 2), 16) / 255;
    return [at(0), at(2), at(4), h.length === 8 ? at(6) : 1];
  }
  m = /^(rgba?|hsla?|oklch|oklab)\(([^()]+)\)$/.exec(v);
  if (!m) return null;
  const p = m[2].split(/[\s,/]+/).filter(Boolean);
  if (p.length < 3 || p.slice(0, 3).some(x => Number.isNaN(parseFloat(x)) && x !== 'none')) return null;
  const alpha = p[3] === undefined ? 1 : clamp(num(p[3]));
  if (m[1].startsWith('rgb')) return [...p.slice(0, 3).map(x => clamp(num(x, 255) / 255)), alpha];
  if (m[1].startsWith('hsl')) {
    const h = ((parseFloat(p[0]) % 360) + 360) % 360;
    const s = clamp(parseFloat(p[1]) / 100);
    const l = clamp(parseFloat(p[2]) / 100);
    const f = n => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4), alpha];
  }
  const L = num(p[0]);
  const lch = m[1] === 'oklch';
  const C = lch ? num(p[1], 0.4) || 0 : 0;
  const H = lch ? (parseFloat(p[2]) || 0) * Math.PI / 180 : 0;
  const a = lch ? C * Math.cos(H) : num(p[1], 0.4) || 0;
  const b = lch ? C * Math.sin(H) : num(p[2], 0.4) || 0;
  const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const g = x => { const c = clamp(x); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; };
  return [
    g(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
    g(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
    g(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3),
    alpha
  ];
}

const luminance = ([r, g, b]) => {
  const f = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
export const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
const chroma = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);
const mix = (a, b, share) => a.slice(0, 3).map((c, i) => c * share + b[i] * (1 - share));
export const toHex = rgb => '#' + rgb.slice(0, 3).map(c => Math.round(clamp(c) * 255).toString(16).padStart(2, '0')).join('');

// ── roles ───────────────────────────────────────────────────────────────────
//
// The names a project uses for each of the kit's roles, in the order they are believed. A
// name is compared bare: `--color-primary`, `--clr-primary` and `--primary` are one name.

const NAMES = {
  primary: ['primary', 'brand', 'brand-primary', 'primary-default', 'action', 'primary-600', 'primary-500', 'brand-600', 'brand-500', 'accent-primary', 'cta', 'accent', 'link'],
  'on-primary': ['primary-foreground', 'on-primary', 'primary-contrast', 'primary-fg', 'brand-foreground', 'on-brand', 'text-on-primary', 'on-accent', 'accent-text'],
  background: ['background', 'bg', 'page', 'canvas', 'bg-page', 'bg-primary', 'body-bg', 'base', 'paper', 'surface-page'],
  surface: ['card', 'panel', 'surface-card', 'bg-card', 'surface', 'surface-1', 'popover', 'paper', 'bg-elevated', 'elevated'],
  'surface-raised': ['surface-raised', 'raised', 'muted', 'surface-2', 'bg-2', 'bg2', 'mist', 'tile', 'secondary', 'surface-sunken', 'subtle'],
  border: ['border', 'line', 'hairline', 'divider', 'border-default', 'border-color', 'stroke', 'outline', 'rule', 'edge'],
  text: ['foreground', 'text', 'ink', 'text-primary', 'fg', 'text-default', 'body', 'content', 'text-1', 'label'],
  'text-secondary': ['text-secondary', 'muted-foreground', 'ink-2', 'ink2', 'text-2', 'graphite', 'fg-muted', 'text-muted', 'soft', 'secondary-text'],
  'text-muted': ['text-tertiary', 'text-muted', 'text-faint', 'faint', 'ink-3', 'ink3', 'text-3', 'fg-subtle', 'placeholder', 'muted-foreground'],
  danger: ['destructive', 'danger', 'error', 'negative', 'red', 'critical'],
  success: ['success', 'positive', 'green', 'ok'],
  warning: ['warning', 'warn', 'caution', 'amber', 'yellow'],
  accent: ['accent', 'secondary-accent', 'highlight'],
  'on-accent': ['accent-foreground', 'on-accent'],
  'primary-soft': ['primary-soft', 'accent-soft', 'brand-soft', 'primary-100', 'primary-light', 'brand-100'],
  ring: ['ring', 'focus', 'focus-ring'],
  'chart-1': ['chart-1'], 'chart-2': ['chart-2'], 'chart-3': ['chart-3'], 'chart-4': ['chart-4'], 'chart-5': ['chart-5']
};
// The roles somebody can set by hand on the Design system page, when the reading is wrong.
export const ROLES = ['primary', 'on-primary', 'background', 'surface', 'surface-raised', 'border', 'text', 'text-secondary', 'text-muted', 'danger', 'success', 'warning', 'accent'];

const FONTS = {
  font: ['font-sans', 'font-body', 'font-base', 'font-family', 'font', 'font-text', 'font-primary', 'font-ui'],
  'font-display': ['font-display', 'font-heading', 'font-headline', 'font-title', 'font-serif'],
  'font-mono': ['font-mono', 'font-code']
};
const bare = name => name.replace(/^--/, '').replace(/^(color|colour|clr|c)-/, '');

// ── putting it together ─────────────────────────────────────────────────────

const SHEET = /\.(css|scss|sass|less|pcss)$/;
const MARKUP = /\.(html|astro|vue|svelte)$/;

function gather(root) {
  const sheets = [];
  walkProject(root, (full, rel, name) => {
    if (sheets.length > 60 || isBuilt(rel)) return;
    const sheet = SHEET.test(name);
    if (!sheet && !MARKUP.test(name)) return;
    let text = '';
    try { if (fs.statSync(full).size > 800000) return; text = fs.readFileSync(full, 'utf8'); } catch (_) { return; }
    // A page with a `<style>` in it declares tokens as much as a stylesheet does.
    if (!sheet) text = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
    if (!text.includes('--')) return;
    const tokens = readSheet(text).filter(t => !t.name.startsWith('--tw-') && !t.name.startsWith('--db-'));
    if (tokens.length >= 3) sheets.push({ file: rel, tokens, sheet, text });
  });
  // The one that declares the most is the design system, and a stylesheet comes before a page.
  return sheets.sort((a, b) => (b.sheet - a.sheet) || (b.tokens.length - a.tokens.length) || a.file.localeCompare(b.file));
}

// A value with every `var()` in it followed to the end. Empty when it leads nowhere, or
// back to itself, which is what `--font-sans: var(--font-sans)` does.
function follow(value, map, depth = 0) {
  if (depth > 12) return '';
  let v = String(value || '');
  while (true) {
    const at = v.lastIndexOf('var(');
    if (at < 0) return v.trim();
    let end = at + 4;
    for (let open = 1; end < v.length && open; end++) { if (v[end] === '(') open++; else if (v[end] === ')') open--; }
    const inside = v.slice(at + 4, end - 1);
    const cut = inside.indexOf(',');
    const name = (cut < 0 ? inside : inside.slice(0, cut)).trim();
    const next = map.has(name) && map.get(name) !== value ? follow(map.get(name), map, depth + 1) : '';
    const got = next || (cut < 0 ? '' : inside.slice(cut + 1).trim());
    if (!got) return '';
    v = v.slice(0, at) + got + v.slice(end);
  }
}

// `--primary: 222 47% 11%` is how one generation of shadcn wrote a colour: the numbers
// alone, wrapped where they are used.
function asColour(value) {
  const v = String(value || '').trim();
  if (/^[\d.]+(deg)?\s+[\d.]+%\s+[\d.]+%(\s*\/\s*[\d.]+%?)?$/.test(v)) return `hsl(${v})`;
  if (/^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}$/.test(v)) return `rgb(${v.replace(/[\s,]+/g, ' ')})`;
  return v;
}

function roles(map, order) {
  const byName = new Map();
  for (const name of order) {
    const key = bare(name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(name);
  }
  const out = {};
  const from = {};
  for (const [role, names] of Object.entries(NAMES)) {
    for (const want of names) {
      let done = false;
      for (const name of byName.get(want) || []) {
        const value = asColour(follow(map.get(name), map));
        const rgb = parseColour(value);
        // A colour nobody can see through to is not a colour to draw with: `transparent`
        // for a page whose real ground is a gradient says to look further.
        if (!rgb || rgb[3] < 0.04) continue;
        // `--accent` is the brand in one project and a grey hover in the next. It is only
        // taken for the action colour when it is a colour.
        if (role === 'primary' && /^(accent|link)$/.test(want) && chroma(rgb) < 0.15) continue;
        out[role] = value;
        from[role] = name;
        done = true;
        break;
      }
      if (done) break;
    }
  }
  return { out, from };
}

// What the project does not say, worked out from what it does.
function complete(out, from, { dark, light }) {
  const given = role => out[role] && parseColour(out[role]);
  const put = (role, value, why) => { if (!out[role]) { out[role] = value; from[role] = why; } };
  if (dark) {
    put('background', '#111113', 'neutral');
    put('primary', light.primary, light.primary ? 'the light theme' : '');
  } else put('background', '#ffffff', 'neutral');
  if (!out.primary) delete out.primary;
  const ground = given('background');
  const isDark = luminance(ground) < 0.2;
  put('text', isDark ? '#f5f5f6' : '#17181a', 'neutral');
  const ink = given('text');
  const solid = ground[3] < 1 ? mix(ground, isDark ? [0, 0, 0] : [1, 1, 1], ground[3]) : ground;
  put('surface', toHex(isDark ? mix(ink, solid, 0.06) : solid), 'from the background');
  put('surface-raised', toHex(mix(ink, solid, isDark ? 0.1 : 0.035)), 'from the background');
  put('border', toHex(mix(ink, solid, 0.13)), 'from the text');
  put('text-secondary', toHex(mix(ink, solid, 0.7)), 'from the text');
  put('text-muted', toHex(mix(ink, solid, 0.55)), 'from the text');
  const main = given('primary');
  if (main) {
    const white = [1, 1, 1];
    const black = [0.07, 0.07, 0.08];
    // White on anything it is readable on, because that is what a person would choose, and
    // near black on a yellow, because white on yellow is a button nobody can read.
    put('on-primary', contrast(main, white) >= 3 || contrast(main, white) > contrast(main, black) ? '#ffffff' : '#121214', 'by contrast');
    put('primary-soft', `color-mix(in srgb, ${out.primary} 12%, ${out.surface})`, 'from the primary');
  }
  return out;
}

// A page the project has no colour for at all: the first real colour it declares. A guess,
// and said to be one, so the person can put it right on the Design system page.
function guessPrimary(map, order) {
  for (const name of order) {
    if (/(bg|background|surface|soft|light|danger|error|success|warning|destructive|red|green|amber|yellow|dark)/i.test(name)) continue;
    const value = asColour(follow(map.get(name), map));
    const rgb = parseColour(value);
    if (rgb && rgb[3] === 1 && chroma(rgb) > 0.35) return { value, name };
  }
  return null;
}

const RADII = ['sm', 'md', 'lg', 'xl', '2xl'];
const STEPS = ['1', '2', '3', '4', '5', '6', '7', '8', '10', '12', '16'];

export function readWebTokens(root, { set = {} } = {}) {
  const sheets = gather(root);
  // The design system, and any smaller file beside it that adds to it. A second full
  // palette in the same repo (another app, another theme) is not this one's.
  const main = sheets[0];
  const lightMap = new Map();
  const darkMap = new Map();
  if (main) {
    const near = sheets.filter(s => s === main || (s.sheet && path.dirname(s.file) === path.dirname(main.file)));
    for (const sheet of near) {
      for (const t of sheet.tokens) {
        const into = t.dark ? darkMap : lightMap;
        // A name that points at itself is a slot something else fills. Keep a real value.
        if (into.has(t.name) && (sheet !== main || t.value.includes(`var(${t.name}`))) continue;
        into.set(t.name, t.value);
      }
    }
  }
  if (!main && !Object.keys(set).length) return null;

  const order = [...lightMap.keys()];
  const l = roles(lightMap, order);
  let guessed = false;
  if (!l.out.primary) {
    const g = guessPrimary(lightMap, order);
    if (g) { l.out.primary = g.value; l.from.primary = g.name; guessed = true; }
  }
  // What a person chose for a role is not an opinion to weigh against the reading.
  for (const [role, value] of Object.entries(set || {})) {
    if (!ROLES.includes(role) || !value) continue;
    const real = value.startsWith('--') ? asColour(follow(lightMap.get(value), lightMap)) : value;
    if (!parseColour(real)) continue;
    l.out[role] = real; l.from[role] = value.startsWith('--') ? value : 'set by hand';
    if (role === 'primary') guessed = false;
  }
  if (!Object.keys(l.out).length && !lightMap.size) return null;
  complete(l.out, l.from, { dark: false });

  const both = new Map([...lightMap, ...darkMap]);
  const hasDark = darkMap.size > 0;
  const d = hasDark ? roles(both, [...both.keys()]) : { out: {}, from: {} };
  for (const [role, value] of Object.entries(set || {})) {
    if (!value || !value.startsWith('--') || !ROLES.includes(role)) continue;
    const real = asColour(follow(both.get(value), both));
    if (hasDark && parseColour(real)) d.out[role] = real;
  }
  // A dark theme that only redefines some of its neutrals (or keeps a second palette the
  // dark block never mentions) would put the light page's cream behind white words. A
  // neutral that is the same in both is one the dark theme did not set.
  for (const role of ['background', 'surface', 'surface-raised', 'border', 'text', 'text-secondary', 'text-muted']) {
    if (d.out[role] && d.out[role] === l.out[role]) { delete d.out[role]; delete d.from[role]; }
  }
  if (hasDark && !d.out.primary && guessed) d.out.primary = l.out.primary;
  complete(d.out, d.from, { dark: true, light: l.out });

  // Everything that is not a colour.
  const size = {};
  const px = v => { const m = /^([\d.]+)(px|rem|em)$/.exec(v); return m ? (m[2] === 'px' ? +m[1] : +m[1] * 16) : null; };
  const value = name => (lightMap.has(name) ? follow(lightMap.get(name), lightMap) : '');
  const base = value('--radius');
  const share = { sm: 0.6, md: 0.8, lg: 1, xl: 1.4, '2xl': 1.8 };
  for (const step of RADII) {
    const own = value(`--radius-${step}`) || value(`--rounded-${step}`);
    if (own) size[`--db-radius-${step}`] = own;
    else if (px(base) !== null) size[`--db-radius-${step}`] = `${Math.round(px(base) * share[step] * 10) / 10}px`;
  }
  for (const step of STEPS) {
    const own = value(`--space-${step}`) || value(`--spacing-${step}`);
    if (px(own) !== null) size[`--db-space-${step}`] = own;
  }
  for (const [ours, theirs] of [
    ['--db-shadow', ['--shadow-card', '--elevation-card', '--shadow-sm', '--shadow', '--shadow-md']],
    ['--db-shadow-lg', ['--shadow-lg', '--shadow-xl', '--elevation-card-hover', '--shadow-popover']],
    ['--db-ease', ['--ease-out-soft', '--ease-out', '--ease', '--ease-standard']],
    ['--db-duration', ['--duration-base', '--duration', '--duration-normal']]
  ]) {
    const hit = theirs.map(value).find(Boolean);
    if (hit) size[ours] = hit;
  }

  const type = readType(root, sheets, value, main);
  return {
    file: main ? main.file : '', files: sheets.slice(0, 6).map(s => s.file), guessed, hasDark,
    light: l.out, dark: d.out, from: l.from, size, type,
    own: { light: lightMap, dark: darkMap }
  };
}

// ── type ────────────────────────────────────────────────────────────────────

const GENERIC = /^(ui-)?(sans-serif|serif|monospace|system-ui|rounded|inherit|initial|cursive)$|^-apple-system$|^BlinkMacSystemFont$|^(Segoe UI|Roboto|Helvetica( Neue)?|Arial|SF[ -]?Pro.*|SFMono.*|Menlo|Monaco|Consolas|Georgia|Times.*|Courier.*|Liberation.*|Apple Color Emoji|Noto Color Emoji)$/i;
const firstFamily = stack => stack.split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).find(f => f && !GENERIC.test(f)) || '';

function readType(root, sheets, value) {
  const out = { stacks: {}, families: [] };
  // next/font puts the face in a variable from JavaScript, so the stylesheet only ever
  // says `var(--font-sans)`: which face it is, is in the layout.
  const next = new Map();
  walkProject(root, (full, rel, name) => {
    if (!/^(layout|_app|_document|fonts?|index)\.(t|j)sx?$/.test(name)) return;
    let text = '';
    try { text = fs.readFileSync(full, 'utf8'); } catch (_) { return; }
    if (!text.includes('next/font')) return;
    for (const m of text.matchAll(/=\s*([A-Z]\w+)\(\s*\{([\s\S]*?)\}\s*\)/g)) {
      const v = /variable\s*:\s*['"](--[\w-]+)['"]/.exec(m[2]);
      if (v) next.set(v[1], m[1].replace(/_/g, ' '));
    }
  });
  for (const [role, names] of Object.entries(FONTS)) {
    for (const n of names) {
      const name = `--${n}`;
      const real = value(name);
      const face = next.get(name);
      const stack = face ? `'${face}', ${role === 'font-mono' ? 'ui-monospace, monospace' : 'system-ui, sans-serif'}` : real;
      if (!stack || !/[a-z]/i.test(stack) || /^[\d.]+(px|rem)/.test(stack)) continue;
      out.stacks[role] = stack;
      break;
    }
  }
  // Nothing declared, so whatever the body is set in.
  if (!out.stacks.font) {
    for (const s of sheets) {
      const m = /(?:^|[},\s])(?:html|body)\b[^{}]*\{[^{}]*?font-family\s*:\s*([^;}]+)/i.exec(s.text);
      if (m && !m[1].includes('var(')) { out.stacks.font = m[1].trim(); break; }
    }
  }
  out.families = [...new Set(Object.values(out.stacks).map(firstFamily).filter(Boolean))];
  return out;
}

// The files for those faces, out of the project's own packages. A page set in the right
// name with no file behind it is drawn in the system face, which looks finished and is
// wrong. Only what is already on this machine: nothing is fetched from anywhere.
export function webFontCss(root, families) {
  const found = [];
  for (const family of families || []) {
    const slug = family.replace(/\s+Variable$/i, '').toLowerCase().replace(/\s+/g, '-');
    let dir = root;
    let hit = '';
    for (let i = 0; i < 6 && !hit; i++) {
      for (const pack of [`@fontsource-variable/${slug}`, `@fontsource/${slug}`]) {
        const file = path.join(dir, 'node_modules', pack, 'index.css');
        if (fs.existsSync(file)) { hit = file; break; }
      }
      if (dir === path.dirname(dir)) break;
      dir = path.dirname(dir);
    }
    if (!hit) {
      const built = nextFaces(root, family);
      if (built) found.push(built);
      continue;
    }
    try {
      let css = fs.readFileSync(hit, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const home = path.dirname(fs.realpathSync(hit));
      css = css.replace(/url\(\s*['"]?(\.[^'")]+)['"]?\s*\)/g, (_, rel) =>
        `url('/@fs${path.resolve(home, rel).split(path.sep).map(encodeURIComponent).join('/')}')`);
      // The package calls it `Inter Variable` and a stylesheet often just says `Inter`.
      css = css.replace(/font-family\s*:\s*[^;]+;/g, `font-family: '${family}';`);
      found.push(css.replace(/\s+/g, ' '));
    } catch (_) {}
  }
  return found.join('\n');
}

// next/font downloads a face once and keeps it in the project's own build folder, which is
// the only copy of it there is: no package holds it.
function nextFaces(root, family) {
  const faces = [];
  const seen = new Set();
  let files = 0;
  const walk = (dir, depth) => {
    if (depth > 4 || files > 80 || faces.length > 40) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.name.endsWith('.css')) continue;
      files++;
      let css = '';
      try { if (fs.statSync(full).size > 3000000) continue; css = fs.readFileSync(full, 'utf8'); } catch (_) { continue; }
      for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
        const name = /font-family\s*:\s*['"]?([^;'"]+)/.exec(m[1]);
        if (!name || name[1].trim().replace(/^__|_[0-9a-f]{6}$/g, '').replace(/_/g, ' ') !== family) continue;
        const src = /url\(\s*['"]?([^'")]+\.woff2?)['"]?\s*\)/.exec(m[1]);
        if (!src) continue;
        // The address is the site's (`/_next/static/media/x.woff2`) or relative to the file.
        const at = src[1].startsWith('/')
          ? ['static', 'dev/static'].map(s => path.join(root, '.next', s, src[1].replace(/^\/_next\/static\//, ''))).find(f => fs.existsSync(f))
          : path.resolve(path.dirname(full), src[1]);
        if (!at || !fs.existsSync(at) || seen.has(at)) continue;
        seen.add(at);
        const body = m[1].replace(/font-family\s*:[^;]+/, `font-family: '${family}'`)
          .replace(/src\s*:[^;]+/, `src: url('/@fs${at.split(path.sep).map(encodeURIComponent).join('/')}')`);
        faces.push(`@font-face {${body}}`);
      }
    }
  };
  for (const at of ['.next/static', '.next/dev/static']) walk(path.join(root, at), 0);
  return faces.join('\n');
}

export function webTokenCss(web) {
  if (!web) return '';
  const block = (pairs, at) => (pairs.length ? `${at} {\n${pairs.map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}` : '');
  // Never the project's own names with a `</style` or a brace in them: this goes into a page.
  const safe = v => !/[<{}]/.test(v);
  const own = map => [...map].filter(([k, v]) => safe(v) && !v.includes(`var(${k}`)).slice(0, 500);
  const L = [];
  L.push('@layer designbook {');
  L.push(block(own(web.own.light), ':root'));
  L.push(block(own(web.own.dark), ':root[data-scheme="dark"]'));
  L.push('}');
  const pairs = set => Object.entries(set).filter(([, v]) => v && safe(v)).map(([k, v]) => [`--db-${k}`, v]);
  const type = Object.entries(web.type.stacks).filter(([, v]) => safe(v)).map(([k, v]) => [`--db-${k}`, v]);
  L.push(block([...pairs(web.light), ...Object.entries(web.size), ...type], ':root'));
  L.push(block(pairs(web.dark), ':root[data-scheme="dark"]'));
  return L.filter(Boolean).join('\n');
}
