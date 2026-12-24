// What the board does with git, in one of four ways, and the one place that says so.
//
//   push     every change is committed to the branch you are on, and sent to its remote
//   local    committed, never sent
//   off      nothing is committed; the files are saved to disk and show in `git status`
//   private  nothing is committed and git does not see the board at all
//
// `private` is the one for somebody else's repo. Off stops the board's own commits, but its
// files still sit in `git status`, and the next `git add -A` by a person or an agent sweeps
// them into a commit about something else. Private lists them in `.git/info/exclude`, which
// is this clone's own ignore file: it is never committed, so nobody else sees that either.
//
// CommonJS, because the extension needs it as well as the board's server.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MODES = ['push', 'local', 'off', 'private'];
const START = '# design-book:start (this clone only, written by the board\'s Private mode)';
const END = '# design-book:end';

// What a board file says. `on` and nothing at all are both "whatever the editor says".
const modeOf = said => (MODES.includes(said) ? said : '');
// The stricter of the two. The editor's setting is a promise about every board, so a board
// file somebody else committed can never make this one commit more than was agreed to.
const stricter = (a, b) => MODES[Math.max(MODES.indexOf(modeOf(a) || 'push'), MODES.indexOf(modeOf(b) || 'push'))];

const real = p => { try { return fs.realpathSync(p); } catch (_) { return p; } };

// Where this clone's own ignore file is, asked of git: a worktree and a submodule keep it
// somewhere else than `.git/info`.
function home(folder) {
  const ask = (...args) => execFileSync('git', args, {
    cwd: folder, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
  try {
    const top = real(ask('rev-parse', '--show-toplevel'));
    const file = path.resolve(real(folder), ask('rev-parse', '--git-path', 'info/exclude'));
    return top && file ? { top, file } : null;
  } catch (_) { return null; }
}

// The board's lines in that file, put there or taken away. Everything else in it is kept
// exactly as it is. Several boards in one repo share the one block.
function hideFromGit(boardFile, studioRoot, hidden) {
  const at = home(path.dirname(boardFile));
  if (!at) return { ok: false, why: 'this board is not inside a git repo' };
  const rel = p => '/' + path.relative(at.top, path.join(real(path.dirname(p)), path.basename(p))).split(path.sep).join('/');
  const escape = p => p.replace(/([*?[\]\\])/g, '\\$1').replace(/ $/, '\\ ');
  const mine = [escape(rel(boardFile)), escape(rel(studioRoot)), '/CLAUDE.local.md'];
  if (mine.some(p => p.startsWith('/..'))) return { ok: false, why: 'the board sits outside this repo' };
  let text = '';
  try { text = fs.readFileSync(at.file, 'utf8'); } catch (_) {}
  const from = text.indexOf(START);
  const to = text.indexOf(END);
  const had = from >= 0 && to > from ? text.slice(from + START.length, to).split('\n').map(s => s.trim()).filter(Boolean) : [];
  const rest = from >= 0 && to > from ? text.slice(0, from) + text.slice(to + END.length).replace(/^\n/, '') : text;
  let lines = had.filter(l => !mine.includes(l));
  if (hidden) lines = [...lines, ...mine];
  // Another private board in this repo still needs the shared line.
  // And the rules file made while this one was private stays out of the way: it is a local
  // file by its own name, whatever the board does next.
  else if (lines.length || fs.existsSync(path.join(at.top, 'CLAUDE.local.md'))) lines.push('/CLAUDE.local.md');
  const next = (lines.length
    ? `${rest.replace(/\n*$/, rest.trim() ? '\n' : '')}${START}\n${lines.join('\n')}\n${END}\n`
    : rest);
  if (next !== text) {
    try {
      fs.mkdirSync(path.dirname(at.file), { recursive: true });
      fs.writeFileSync(at.file, next);
    } catch (err) { return { ok: false, why: err.message }; }
  }
  if (hidden) takeRules(at.top);
  // An ignore file does nothing for a file git already carries, and that has to be said:
  // a board committed before it was made private is still in every `git status`.
  let tracked = 0;
  if (hidden) {
    try {
      tracked = execFileSync('git', ['ls-files', '-z', '--', boardFile, studioRoot], {
        cwd: at.top, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26
      }).split('\0').filter(Boolean).length;
    } catch (_) {}
  }
  return { ok: true, tracked };
}

// The board's block in the repo's CLAUDE.md, moved to CLAUDE.local.md.
//
// Opening a board writes that block, so a board made private a minute after it was opened
// had already changed a file of somebody else's repo. It is moved only when git's own copy
// does not carry it: a block somebody committed is the repo's, and stays.
const RULES = ['<!-- design-book:start -->', '<!-- design-book:end -->'];
function takeRules(top) {
  const file = path.join(top, 'CLAUDE.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
  const from = text.indexOf(RULES[0]);
  const to = text.indexOf(RULES[1]);
  if (from < 0 || to < from) return;
  let committed = null;
  try {
    committed = execFileSync('git', ['show', 'HEAD:CLAUDE.md'], { cwd: top, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (_) {}
  if (committed && committed.includes(RULES[0])) return;
  const block = text.slice(from, to + RULES[1].length);
  const local = path.join(top, 'CLAUDE.local.md');
  let there = '';
  try { there = fs.readFileSync(local, 'utf8'); } catch (_) {}
  try {
    if (!there.includes(RULES[0])) fs.writeFileSync(local, (there.trim() ? there.replace(/\s*$/, '\n\n') : '') + block + '\n');
    let left = text.slice(0, from).replace(/\s*$/, '\n') + text.slice(to + RULES[1].length).replace(/^\s*\n/, '');
    // Put back to the letter when the block was the only difference.
    if (committed !== null && left.trim() === committed.trim()) left = committed;
    // A file the board made, holding nothing but the title it gave it.
    if (committed === null && /^\s*(# [^\n]*)?\s*$/.test(left)) fs.unlinkSync(file);
    else fs.writeFileSync(file, left);
  } catch (_) {}
}

module.exports = { MODES, modeOf, stricter, hideFromGit };
