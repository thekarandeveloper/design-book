// The kit, as a list an agent can read in one go, and pages made out of it in one call.
//
// The kit was there and nobody used it: across three real boards, every page imported
// `Screen` and wrote the rest by hand. An agent in another repo cannot see the extension's
// folder, so the parts were a list of names with no props, and guessing a prop costs a
// failed compile. So the list is read out of the components themselves, which means it can
// never be out of date, and `compose` turns a few lines of JSON into the page.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'astro-kit');
export const FOLDERS = ['base', 'web', 'ios', 'android', 'social'];

const balanced = (text, from, open = '{', close = '}') => {
  let deep = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === open) deep++;
    else if (text[i] === close && --deep === 0) return text.slice(from + 1, i);
  }
  return '';
};

// The members of an interface: name, whether it can be left out, its type, what it is for.
function members(body) {
  const out = [];
  let deep = 0;
  let from = 0;
  let quote = '';
  const take = raw => {
    const note = (/\/\*\*?([\s\S]*?)\*\//.exec(raw) || [])[1];
    const bare = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').trim();
    const m = /^([\w$]+)(\?)?\s*:\s*([\s\S]+)$/.exec(bare);
    if (m) out.push({ name: m[1], optional: !!m[2], type: m[3].replace(/\s+/g, ' '), note: note ? note.replace(/^\s*\*/gm, ' ').replace(/\s+/g, ' ').trim() : '' });
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '/' && body[i + 1] === '*') { i = body.indexOf('*/', i) + 1; if (i <= 0) break; continue; }
    if (c === "'" || c === '"') quote = c;
    else if ('{[(<'.includes(c)) deep++;
    else if ('}])>'.includes(c)) deep--;
    else if (c === ';' && !deep) { take(body.slice(from, i)); from = i + 1; }
  }
  take(body.slice(from));
  return out;
}

function read(folder, file) {
  const text = fs.readFileSync(path.join(KIT, folder, file), 'utf8');
  const front = (/^---\n([\s\S]*?)\n---/.exec(text) || [])[1] || '';
  const says = (/^((?:\/\/.*\n?)+)/.exec(front) || [])[1] || '';
  const about = says.split('\n').map(l => l.replace(/^\/\/ ?/, '')).join('\n').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
  // What each prop is when it is left out.
  const defaults = {};
  const at = front.search(/(const|let)\s*\{/);
  if (at >= 0) {
    const body = balanced(front, front.indexOf('{', at)).replace(/\/\/.*$/gm, '');
    for (const m of body.matchAll(/(\w+)(?:\s*:\s*\w+)?\s*=\s*('[^']*'|"[^"]*"|\[\]|\{\}|[\w.+-]+)/g)) defaults[m[1]] = m[2];
  }
  let props = [];
  const face = front.search(/interface Props\s*\{/);
  if (face >= 0) {
    props = members(balanced(front, front.indexOf('{', face)));
    // A list of a named shape says nothing unless the shape is there too.
    for (const p of props) {
      const named = /^([A-Z]\w+)(\[\])?$/.exec(p.type);
      const i = named ? front.search(new RegExp(`(interface|type) ${named[1]}\\b[^{]*\\{`)) : -1;
      if (i >= 0) p.type = `{ ${members(balanced(front, front.indexOf('{', i))).map(m => `${m.name}${m.optional ? '?' : ''}: ${m.type}`).join('; ')} }${named[2] || ''}`;
    }
  } else if (at >= 0) {
    // Some of the older ones only take their props apart. The names and the defaults are
    // enough to use one.
    const body = balanced(front, front.indexOf('{', at)).replace(/\/\/.*$/gm, '');
    for (const part of body.split(',')) {
      const name = (/^\s*(\w+)/.exec(part) || [])[1];
      if (!name) continue;
      const d = defaults[name];
      props.push({ name, optional: true, type: d === undefined ? 'any' : /^['"]/.test(d) ? 'string' : /^(true|false)$/.test(d) ? 'boolean' : /^-?[\d.]+$/.test(d) ? 'number' : 'any', note: '' });
    }
  }
  // `active = items[0]` is the first of the list, and reading it as the whole list is wrong.
  for (const p of props) if (defaults[p.name] !== undefined && !/^[a-z]\w*$/.test(defaults[p.name].replace(/^(true|false)$/, '1')) && !/^(''|""|\[\]|\{\})$/.test(defaults[p.name])) p.default = defaults[p.name];
  const markup = text.slice(text.indexOf('\n---', 3) + 4).replace(/<style[\s\S]*?<\/style>/g, '');
  const slots = [...markup.matchAll(/<slot(?:\s+name="([\w-]+)")?/g)].map(m => m[1] || 'default');
  const name = file.replace(/\.astro$/, '');
  return { name, folder, use: `${folder}/${name}`, import: `@kit/${folder}/${name}.astro`, about, props, slots: [...new Set(slots)] };
}

// Read again only when a file in the kit is newer, which on an installed copy is never.
let cache = { key: '', list: [] };
export function readKit() {
  const files = FOLDERS.flatMap(folder => {
    let names = [];
    try { names = fs.readdirSync(path.join(KIT, folder)).filter(f => f.endsWith('.astro')); } catch (_) {}
    return names.map(f => [folder, f]);
  });
  const key = files.map(([d, f]) => { try { return `${d}/${f}${fs.statSync(path.join(KIT, d, f)).mtimeMs}`; } catch (_) { return ''; } }).join();
  if (cache.key !== key) {
    cache = { key, list: files.map(([d, f]) => { try { return read(d, f); } catch (_) { return null; } }).filter(Boolean) };
  }
  return cache.list;
}

export function readRecipes() {
  try { return JSON.parse(fs.readFileSync(path.join(KIT, 'recipes.json'), 'utf8')); } catch (_) { return {}; }
}

const signature = c => {
  const props = c.props.map(p => `${p.name}${p.optional ? '?' : ''}: ${p.type}${p.default ? ` = ${p.default}` : ''}`).join(', ');
  const slots = c.slots.length ? `  [slot${c.slots.length > 1 || c.slots[0] !== 'default' ? `s: ${c.slots.join(', ')}` : ''}]` : '';
  return `${c.use}(${props})${slots}`;
};

// The list as text: one line of what it is, one line of how it is called. A session pays
// for this once, so it is only what somebody needs to write a page and nothing else.
export function kitText({ kind = '', name = '' } = {}) {
  const all = readKit();
  if (name) {
    const c = all.find(k => k.name.toLowerCase() === name.toLowerCase().replace(/^.*\//, ''));
    if (!c) return '';
    return [`${c.use}  import ${c.name} from '${c.import}'`, c.about, signature(c), ...c.props.filter(p => p.note).map(p => `  ${p.name}: ${p.note}`)].join('\n');
  }
  const want = kind ? FOLDERS.filter(f => f === kind || f === 'base') : FOLDERS;
  const L = ['Import one as `@kit/<folder>/<Name>.astro`. Every colour, face and corner in them is already this project\'s own.', ''];
  for (const folder of want) {
    L.push(`## ${folder}`);
    for (const c of all.filter(k => k.folder === folder)) L.push(`- ${signature(c)}\n  ${c.about}`);
    L.push('');
  }
  const recipes = Object.entries(readRecipes()).filter(([, r]) => !kind || r.kind === kind);
  if (recipes.length) {
    L.push('## recipes, whole pages to start from');
    for (const [id, r] of recipes) L.push(`- ${id}: ${r.about} (${r.blocks.map(b => b.use.replace(/^.*\//, '')).join(', ')})`);
  }
  return L.join('\n');
}

// ── composing ───────────────────────────────────────────────────────────────

const near = (word, words) => words
  .map(w => [w, [...word.toLowerCase()].filter(ch => w.toLowerCase().includes(ch)).length - Math.abs(w.length - word.length) + (w.toLowerCase().includes(word.toLowerCase()) || word.toLowerCase().includes(w.toLowerCase()) ? 20 : 0)])
  .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => w);

const js = value => JSON.stringify(value).replace(/</g, '\\u003c');
// Anything but a plain word goes in as an expression. A list goes one thing to a line, so
// the page reads as something a person wrote and can change by hand.
function attribute(name, value, pad) {
  if (value === true) return name;
  if (typeof value === 'string' && !/["{}<>\n\\&]/.test(value)) return `${name}="${value}"`;
  if (Array.isArray(value) && value.length > 1 && js(value).length > 80) return `${name}={[\n${value.map(v => `${pad}    ${js(v)}`).join(',\n')}\n${pad}  ]}`;
  return `${name}={${js(value)}}`;
}

// A page from a description of it. Says everything that is wrong at once rather than the
// first thing, because each answer costs whoever is asking another turn.
export function composePage(asked, { parts = [] } = {}) {
  const kit = readKit();
  const errors = [];
  const warnings = [];
  const recipes = readRecipes();
  let base = {};
  if (asked.recipe) {
    base = recipes[asked.recipe];
    if (!base) return { errors: [`no recipe called ${asked.recipe}. There are: ${Object.keys(recipes).join(', ')}`] };
  }
  let blocks = JSON.parse(JSON.stringify(asked.blocks || base.blocks || []));
  if (!Array.isArray(blocks) || !blocks.length) return { errors: ['blocks is a list of {use, props, children}, or give a recipe'] };
  // `set` fills in a recipe by the name of the part: the first one of that name, or
  // `WebSplit#2` for the second.
  for (const [key, props] of Object.entries(asked.set || {})) {
    const [name, n = '1'] = key.split('#');
    const found = [];
    const look = list => { for (const b of list || []) if (b && typeof b === 'object') { if (String(b.use || '').split('/').pop() === name) found.push(b); if (Array.isArray(b.children)) look(b.children); } };
    look(blocks);
    const hit = found[Number(n) - 1];
    if (!hit) { errors.push(`set: this page has no ${key}`); continue; }
    if (props === null) hit.drop = true; else hit.props = { ...(hit.props || {}), ...props };
  }
  const keep = list => list.filter(b => !(b && b.drop)).map(b => (b && Array.isArray(b.children) ? { ...b, children: keep(b.children) } : b));
  blocks = keep(blocks);

  const imports = new Map([['Screen', '@kit/base/Screen.astro']]);
  const folders = new Set();
  let shell = false;

  const write = (block, pad) => {
    if (typeof block === 'string') return pad + (/[{}<>]/.test(block) ? `{${js(block)}}` : block);
    if (!block || typeof block.use !== 'string') { errors.push(`every block needs a "use": ${js(block).slice(0, 80)}`); return ''; }
    const name = block.use.replace(/\.astro$/, '').split('/').pop();
    const part = /parts\//.test(block.use) || (!kit.some(k => k.name === name) && parts.includes(name));
    const c = part ? null : kit.find(k => k.name === name);
    if (part && !parts.includes(name)) { errors.push(`no part called ${name} on this board. There are: ${parts.join(', ') || 'none yet'}`); return ''; }
    if (!part && !c) { errors.push(`no component called ${block.use}. Close: ${near(name, kit.map(k => k.name)).join(', ')}`); return ''; }
    imports.set(name, part ? `@board/parts/${name}.astro` : c.import);
    if (c) folders.add(c.folder);
    if (name === 'AppShell') shell = true;
    const props = block.props || {};
    if (c) {
      const known = c.props.map(p => p.name);
      for (const p of Object.keys(props)) if (!known.includes(p)) errors.push(`${name} has no "${p}". It takes: ${known.join(', ') || 'nothing'}`);
      for (const p of c.props) if (!p.optional && props[p.name] === undefined) errors.push(`${name} needs "${p.name}": ${p.type}`);
      for (const p of c.props) {
        const v = props[p.name];
        const choices = /^'[^']*'(\s*\|\s*'[^']*')+$/.test(p.type) ? [...p.type.matchAll(/'([^']*)'/g)].map(m => m[1]) : null;
        if (v !== undefined && choices && !choices.includes(v)) errors.push(`${name} ${p.name} is one of ${choices.join(', ')}, not ${js(v)}`);
        if (v !== undefined && /\[\]$/.test(p.type) && !Array.isArray(v)) errors.push(`${name} ${p.name} is a list: ${p.type}`);
      }
      if (block.children && !c.slots.length) warnings.push(`${name} has nowhere to put children, so they are not drawn`);
    }
    const attrs = Object.entries(props).map(([k, v]) => attribute(k, v, pad));
    if (block.slot) attrs.unshift(`slot="${block.slot}"`);
    const long = attrs.join(' ').length > 100 || attrs.some(a => a.includes('\n'));
    const open = `${pad}<${name}${attrs.length ? (long ? `\n${attrs.map(a => `${pad}  ${a}`).join('\n')}\n${pad}` : ' ' + attrs.join(' ')) : ''}`;
    const kids = block.children === undefined ? [] : Array.isArray(block.children) ? block.children : [block.children];
    if (!kids.length) return `${open}${open.endsWith('\n' + pad) ? '' : ' '}/>`;
    return `${open}>\n${kids.map(k => write(k, pad + '  ')).filter(Boolean).join('\n')}\n${pad}</${name}>`;
  };
  const body = blocks.map(b => write(b, '  ')).filter(Boolean).join('\n');
  if (errors.length) return { errors: [...new Set(errors)] };

  const kind = folders.has('ios') ? 'ios' : folders.has('android') ? 'android' : folders.has('social') ? 'social' : 'web';
  const size = { ios: [393, 852], android: [360, 800], social: [1080, 1080], web: [1440, 900] }[kind];
  const width = Math.max(40, Math.round(Number(asked.width) || base.width || size[0]));
  const height = Math.max(40, Math.round(Number(asked.height) || base.height || size[1]));
  const device = asked.device || base.device || (kind === 'ios' ? 'iphone' : kind === 'android' ? 'android' : kind === 'web' && width > 820 ? 'web' : 'none');
  const grow = asked.grow ?? base.grow ?? (kind !== 'social' && !shell);
  const scheme = asked.scheme || base.scheme;
  const title = String(asked.title || base.title || asked.recipe || 'New page');
  return {
    title, width, height, grow, kind, warnings,
    source: named => {
      const attrs = [attribute('title', named, ''), `device="${device}"`, `width={${width}}`, `height={${height}}`];
      if (grow) attrs.push('grow');
      if (scheme === 'dark') attrs.push('scheme="dark"');
      const ground = asked.background || base.background || (kind === 'web' ? 'var(--db-background, #FFFFFF)' : '');
      if (ground) attrs.push(attribute('background', ground, ''));
      if (asked.group) attrs.push(attribute('group', String(asked.group), ''));
      if (asked.source) attrs.push(attribute('source', String(asked.source), ''));
      return `---\n${[...imports].map(([n, from]) => `import ${n} from '${from}';`).join('\n')}\n---\n<Screen ${attrs.join(' ')}>\n${body}\n</Screen>\n`;
    }
  };
}
