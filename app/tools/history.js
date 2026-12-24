// The board's own history, on the branch you are already on.
//
// What this replaces: the board used to keep its files on the repo's default branch and
// fetch, merge and push them there on every change, so that a page one person drew was a
// page the next person opened. That is a sharing problem, and it was solved by reaching
// across branches, which is a lot of machinery to have running under somebody who is
// drawing. This does the smaller, plainer thing: whatever branch you are on, a change to
// the board is committed to that branch, and then pushed to that same branch's remote, so
// the remote always has what is on the board. Nothing is ever fetched or merged.
//
// THE RULES, each of which is a way the board could otherwise take something that is not
// its own:
//
//   - Only the board's own files are committed, named explicitly, every time. The commit
//     is made with a pathspec, which commits those paths from the working tree without
//     touching the index, so a change you have staged elsewhere is still staged
//     afterwards and is never swept into a commit you did not make. Compiled bytecode
//     (`__pycache__`, `.pyc`), Finder's `.DS_Store` and anything the repo ignores are never
//     among them, even inside a folder the board owns.
//   - Opening a board is not a change. A commit is made only once one of the board's
//     files differs from how it was when the board opened, which is a person or an agent
//     drawing. Whatever was already different at that moment waits for that first real
//     change and goes in with it.
//   - The board does not move itself onto somebody's feature branch. On a branch that is
//     not the repo's default (origin's HEAD, else main or master), and that does not
//     already carry any of the board's files, nothing is committed, and the state says
//     why. Once somebody commits the board's files to that branch, it carries the board
//     and history works there as anywhere else. This is the incident of 2026-12-15, when
//     the first open of a board committed it onto a branch with an open pull request.
//   - The branch is never changed, nothing is checked out over your work, nothing is
//     fetched, and no history is rewritten. Going back to an older state is a new commit
//     on top, not a reset.
//   - A push only ever sends commits the board made. Pushing a branch sends every commit
//     the remote does not have yet, so before any push the commits it would send are
//     read, and if one of them is somebody's own (not a board commit, or one that touches
//     a file outside the board), nothing is pushed and the state says the board is
//     waiting. Your own work goes to the remote when you send it, never before.
//   - A push only ever sends the branch you are on, to its own upstream (or, with none
//     yet, to a branch of the same name on `origin`, which then becomes its upstream). It
//     is never forced: when the remote has moved on, the push is refused, the refusal is
//     said in the log and in the board's state, and the next commit tries again.
//     Switched off (`designbook.pushHistory`, which reaches here as STUDIO_PUSH=off), the
//     board commits and keeps it local.
//   - Nothing here can stall the board. Every git call has a time limit and is stopped
//     when it runs past it; none of them may ask a person anything (no password, no SSH
//     passphrase, no editor, no signing pinentry), and none of them runs a hook.
//   - Nothing is deleted to make room. Going back writes the old files over the current
//     ones, and the current ones are in the commit that was made a moment before, which
//     is the whole point of committing on every change.
//   - A repo that is not a repo, a board outside any repo, or git missing: everything
//     here answers "no history" and does nothing.
//   - Switched off (the board's own History menu, or `designbook.history` in the editor,
//     both of which are read in keepmode.cjs; `designbook.saveHistory`, which reaches here as STUDIO_HISTORY=off):
//     the same, and nothing is committed at all. Reading an existing history and going
//     back in it still work, because those are asked for rather than automatic. Drawing
//     is saved to disk either way; it is only the commits that stop.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The board's own files: its document, and the parts of its folder that are the work.
// Everything else in the folder is either rebuilt (the rules file, the index, the port) or
// is one person's own state (what is open, what was checked), and belongs to nobody else.
const OWNED_DIRS = ['pages', 'refs', 'parts', 'gen'];
const OWNED_FILES = ['refs.json'];

// What is never committed even inside the board's own folders. `gen/` is where scripts
// that make a page live, and running one leaves Python's bytecode beside it; a repo that
// does not happen to ignore that got every .pyc in its history.
const EXCLUDE = [
  ':(exclude,glob)**/__pycache__/**',
  ':(exclude,glob)**/*.pyc',
  ':(exclude,glob)**/.DS_Store'
];
const junk = f => /(^|\/)__pycache__\//.test(f) || f.endsWith('.pyc') || path.basename(f) === '.DS_Store';

// How a board commit is written, and so how one is recognised before a push. The subject
// is what the history list shows; the trailer is there so the commit says what made it.
const PREFIX = 'Design Book: ';
const TRAILER = 'Design-Book: yes';

// How many commits the list goes back. A board's history is read to find the state you
// want, and nobody scrolls past fifty to find it.
const MOST = 50;

// More unpushed commits than this and the board does not read them one by one: a branch
// that far ahead of its remote is somebody's own work, whatever is in it.
const MOST_AHEAD = 200;

// A git that may never wait on a person. No terminal prompt, no askpass helper (the
// editor's own one opens an input box and waits), no SSH passphrase, no editor, and the
// optional index lock that `status` takes is skipped so the board's reads never collide
// with somebody's own git.
const QUIET = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  SSH_ASKPASS_REQUIRE: 'never',
  GCM_INTERACTIVE: 'never',
  GIT_EDITOR: ':',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=15'
};

// Set on every call, for the same reason. No hook runs (a post-commit hook is not skipped
// by --no-verify, and can take as long as it likes), no commit is signed (signing can ask
// for a passphrase), no filesystem monitor daemon is started, and no automatic gc or
// maintenance runs after a commit.
const SAFE = [
  '-c', `core.hooksPath=${os.devNull}`,
  '-c', 'commit.gpgsign=false',
  '-c', 'core.fsmonitor=false',
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false'
];

// `keep` leaves the output exactly as git wrote it.
//
// Trimming is right for a one-line answer and wrong for a listing: `git status` writes
// a space in the first column when a file is changed in the working tree but not staged,
// so ` M .designbook/pages/01-a.html` arrived as `M .designbook/...`, every path lost its
// first character, and the commit was refused for a pathspec with the dot missing off
// `.designbook`. It only showed on the first entry, and only for that one status, which
// is why it looked like it worked.
//
// A call that runs past its time is answered at once as failed, rather than when git
// closes its output: a push hands its pipes to ssh, and an ssh that hangs keeps them open
// after git itself has been stopped, so waiting for "close" was waiting for ever.
function git(args, cwd, { timeout = 15000, keep = false } = {}) {
  return new Promise(resolve => {
    let settled = false;
    let done = 0;
    const finish = r => {
      if (settled) return;
      settled = true;
      clearTimeout(done);
      resolve(r);
    };
    let proc;
    try {
      proc = spawn('git', [...SAFE, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...QUIET } });
    } catch (_) {
      return finish({ ok: false, out: '', err: 'git could not be started' });
    }
    let out = '';
    let err = '';
    done = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch (_) {}
      const hard = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, 2000);
      if (hard.unref) hard.unref();
      finish({ ok: false, out: '', err: `git ${args[0]} took longer than ${Math.round(timeout / 1000)}s and was stopped` });
    }, timeout);
    proc.stdout.on('data', d => { out += d; });
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', e => finish({ ok: false, out: '', err: e.message }));
    proc.on('close', code => finish({ ok: code === 0, out: keep ? out : out.trim(), err: err.trim() }));
  });
}

export function createHistory({ boardFile, studioRoot, log = () => {}, debounce = 9000, saving = true, pushing = true, offWhy = () => 'history is off in settings (designbook.saveHistory)' }) {
  let repo = '';          // the repo root, once it is known
  let branch = '';        // the branch as of the last look
  let timer = 0;
  let busy = false;
  let again = false;      // a change arrived while a save was running
  let stopped = false;
  // `holdWhy` is why nothing is committed on this branch, `pushWhy` why nothing was pushed.
  let state = { on: false, why: 'looking for a repo', branch: '', at: 0, saving: false, pushed: 0, pushWhy: '', holdWhy: '' };
  const listeners = new Set();

  const tell = () => { for (const fn of listeners) fn(state); };
  const set = patch => { state = { ...state, ...patch }; tell(); };

  const real = p => { try { return fs.realpathSync(p); } catch (_) { return p; } };
  const rel = p => path.relative(repo, real(p)).split(path.sep).join('/');

  // Every path the board owns, relative to the repo root, whether it is there or not.
  // This is what a board commit may touch and nothing else.
  function owned() {
    if (!repo) return [];
    const want = [rel(boardFile)];
    for (const d of OWNED_DIRS) want.push(rel(path.join(studioRoot, d)));
    for (const f of OWNED_FILES) want.push(rel(path.join(studioRoot, f)));
    // Nothing outside the repo, whatever the board file's path turned out to be.
    return want.filter(p => p && !p.startsWith('..'));
  }
  const isOwned = f => owned().some(p => f === p || f.startsWith(p + '/'));

  // The paths this may ever touch, as git wants them.
  //
  // Only the ones that are really there, or that git already knows about. A board with no
  // `gen` folder is the normal case, and git refuses a whole command when one pathspec in
  // it matches nothing: one missing folder stopped every commit the board tried to make.
  // A tracked path that has been deleted is kept, because its deletion is a change to
  // record.
  let known = new Set();
  function paths() {
    return owned().filter(p => {
      if (fs.existsSync(path.join(repo, p))) return true;
      return [...known].some(f => f === p || f.startsWith(p + '/'));
    });
  }

  // What git has on this branch under the board, so a path that only exists in history
  // is still named.
  async function learn() {
    if (!repo) return;
    const out = await git(['ls-files', '-z', '--', rel(studioRoot), rel(boardFile)], repo, { keep: true });
    known = new Set((out.out || '').split('\0').filter(Boolean));
  }

  async function find() {
    const start = path.dirname(studioRoot);
    if (!fs.existsSync(start)) return set({ on: false, why: 'the board folder is not there' });
    const top = await git(['rev-parse', '--show-toplevel'], start);
    if (!top.ok || !top.out) return set({ on: false, why: 'this board is not inside a git repo' });
    // git answers with the path with every link resolved; the board was opened at the path
    // somebody typed. Where any folder above it is a symlink, and on macOS /tmp and /var
    // always are, the two disagree and every path below reads as outside the repo. Both
    // sides are resolved so they can be compared at all.
    repo = real(top.out);
    await learn();
    branch = await current();
    set({ on: true, why: '', branch });
    return true;
  }

  // The branch checked out, or '' when there is none (a detached HEAD, which is also what
  // the middle of a rebase looks like). `symbolic-ref` rather than `rev-parse`, because it
  // answers on a branch with no commits yet.
  async function current() {
    const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], repo);
    return head.ok ? head.out : '';
  }

  // The repo's default branch: what origin says its HEAD is, else main, else master. When
  // none of those is known, the branch you are on counts as the default only if it is the
  // only branch there is, which is a new repo or one nobody branches in.
  async function defaultBranch(now) {
    const o = await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], repo);
    if (o.ok && o.out.startsWith('origin/')) return o.out.slice('origin/'.length);
    for (const name of ['main', 'master']) {
      for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
        if ((await git(['show-ref', '--verify', '--quiet', ref], repo)).ok) return name;
      }
    }
    const all = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repo);
    const names = (all.out || '').split('\n').filter(Boolean);
    if (!names.length || (names.length === 1 && names[0] === now)) return now;
    return '';
  }

  // Why the board may not commit on this branch right now, or '' when it may.
  async function holdReason() {
    const now = await current();
    if (!now) return 'not on a branch, so nothing is committed';
    branch = now;
    if (state.branch !== now) set({ branch: now });
    const main = await defaultBranch(now);
    if (main && now === main) return '';
    // The branch's own commit, not the index: a board file somebody has only staged is
    // not yet a board this branch carries.
    const carried = await git(['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...owned()], repo, { keep: true });
    if (carried.ok && (carried.out || '').split('\0').some(Boolean)) return '';
    return main
      ? `${now} is not ${main} and does not carry the board yet, so nothing is committed here. Commit the board's files to this branch yourself and history starts.`
      : `${now} may not be the default branch and does not carry the board yet, so nothing is committed here.`;
  }

  // The board's files that differ right now, as git names them.
  //
  // This is what is committed, rather than the folders themselves. `git commit` refuses
  // the whole command when one pathspec matches nothing it knows, and an empty `refs/`
  // folder is exactly that: it is there on disk, so naming it looked safe, and every
  // commit the board tried to make in that repo was refused with "pathspec did not match
  // any file(s) known to git". Asking git what changed cannot name something git does not
  // know about, and it does not name an untracked file the repo ignores either.
  //
  // Read with -z, so a file with a space or a quote in its name arrives whole.
  async function changedFiles() {
    if (!repo) return [];
    // Never run without a pathspec. To git an empty one means every file in the repo, so
    // this would answer with somebody's unrelated work and `add` below would quietly do
    // nothing, which is the exact opposite of the promise at the top of this file. If the
    // board's own paths cannot be worked out, there is nothing here to commit.
    const only = paths();
    if (!only.length) return [];
    const out = await git(['status', '--porcelain', '-z', '--untracked-files=all', '--', ...only, ...EXCLUDE], repo, { keep: true });
    const parts = (out.out || '').split('\0').filter(Boolean);
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const status = entry.slice(0, 2);
      const name = entry.slice(3);
      // A rename is two entries: the new name, then the old one it came from.
      if (status[0] === 'R' || status[1] === 'R') {
        const from = parts[++i];
        if (from) files.push(from);
      }
      if (name) files.push(name);
    }
    // Checked again here, so that only what the board owns can ever reach `add`.
    return files.filter(f => isOwned(f) && !junk(f));
  }

  // How the board's files stood when it opened (or when history was turned on), for the
  // ones that already differed then. A file in here that still reads the same has not
  // been changed by anybody since, so it is not a reason to commit.
  let baseline = new Map();
  const hashOf = f => {
    try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(repo, f))).digest('hex'); }
    catch (_) { return ''; }
  };
  async function mark() {
    baseline = new Map();
    for (const f of await changedFiles()) baseline.set(f, hashOf(f));
  }
  const changedSinceOpen = files => files.some(f => !baseline.has(f) || baseline.get(f) !== hashOf(f));

  // What changed, said in a few words, for the commit's subject line.
  //
  // The board document changes on nearly every save, because moving anything writes it,
  // so naming it alongside the pages made every line in the history read
  // "Plate.designbook, something and 40 more" and the list said nothing. The pages are
  // what somebody recognises; the board document is only mentioned when it is the one
  // thing that changed, and then it is called what it is.
  function what(files) {
    if (!files.length) return '';
    const board = path.basename(boardFile);
    const pages = files
      .filter(f => path.basename(f) !== board)
      .map(f => path.basename(f).replace(/\.(astro|html|json)$/, ''));
    if (!pages.length) return 'the board, rearranged';
    if (pages.length === 1) return pages[0];
    if (pages.length === 2) return pages.join(' and ');
    if (pages.length <= 4) return `${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`;
    return `${pages.slice(0, 2).join(', ')} and ${pages.length - 2} more`;
  }

  // One commit of exactly these files, marked as the board's.
  //
  // A new page is a file git has never seen, and `commit -- <file>` cannot commit one of
  // those: it refuses the whole command with "did not match any file(s) known to git".
  // So the files are added first, and only those: `git add -- <files>` leaves everything
  // staged outside them exactly as it was. `commit -- <files>` then commits those files
  // and nothing else, so whatever else somebody has staged is still staged afterwards.
  async function commit(files, subject) {
    await git(['add', '--', ...files], repo);
    return git(['commit', '--no-verify', '-m', `${PREFIX}${subject}`, '-m', TRAILER, '--', ...files], repo);
  }

  // Whether a commit is one the board made: one parent, the board's subject or trailer,
  // and every file it touches one of the board's own. The last is what makes this safe
  // rather than a matter of naming: a person's commit called "Design Book: ..." that
  // touches anything else is still a person's commit.
  async function isBoardCommit(sha) {
    const info = await git(['log', '-1', '--format=%P%x00%B', sha], repo, { keep: true });
    if (!info.ok) return false;
    const [parents = '', body = ''] = info.out.split('\0');
    if (parents.trim().split(/\s+/).filter(Boolean).length > 1) return false;
    if (!body.startsWith(PREFIX) && !body.split('\n').includes(TRAILER)) return false;
    const touched = await git(['diff-tree', '--no-commit-id', '--root', '-r', '--name-only', '-z', sha], repo, { keep: true });
    if (!touched.ok) return false;
    const files = (touched.out || '').split('\0').filter(Boolean);
    return files.length > 0 && files.every(isOwned);
  }

  const waiting = why => {
    if (state.pushWhy !== why) log(`[history] not pushed: ${why}`);
    set({ pushWhy: why });
  };

  // The branch you are on, sent to its remote. Called after every commit the board makes.
  //
  // The branch is read again here rather than trusted from when the board opened, because
  // somebody may have switched branch since, and the commit just made is on the new one.
  // The commit pushed is the one read here, by its id, so a commit somebody makes in the
  // moment between checking and pushing is not sent with it.
  async function push() {
    if (!pushing || !repo) return;
    const now = await current();
    if (!now) return set({ pushWhy: 'not on a branch, so nothing to push to' });
    branch = now;
    const tip = await git(['rev-parse', '--verify', 'HEAD'], repo);
    if (!tip.ok || !tip.out) return set({ pushWhy: 'nothing to push yet' });
    const up = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repo);
    let args;
    let ahead;
    let track = false;
    if (up.ok && up.out.includes('/')) {
      // `origin/feature/x` is the remote `origin` and its branch `feature/x`.
      const remote = up.out.slice(0, up.out.indexOf('/'));
      const theirs = up.out.slice(remote.length + 1);
      ahead = await git(['rev-list', tip.out, '--not', '@{u}'], repo);
      args = ['push', '--no-verify', remote, `${tip.out}:refs/heads/${theirs}`];
    } else {
      const remotes = await git(['remote'], repo);
      if (!(remotes.out || '').split('\n').includes('origin')) {
        return set({ pushWhy: 'this repo has no remote called origin, so the commits stay here' });
      }
      // With no upstream, a push sends everything no remote has yet, which on a branch
      // nobody has pushed is every commit made on it.
      ahead = await git(['rev-list', tip.out, '--not', '--remotes'], repo);
      // Pushed by its id, which `--set-upstream` cannot take, so tracking is set after.
      args = ['push', '--no-verify', 'origin', `${tip.out}:refs/heads/${now}`];
      track = true;
    }
    if (!ahead.ok) return waiting('could not work out what a push would send, so nothing is pushed');
    const shas = (ahead.out || '').split('\n').filter(Boolean);
    if (!shas.length) return set({ pushWhy: '' });
    if (shas.length > MOST_AHEAD) return waiting('your own commits are not pushed yet, so the board waits');
    for (const sha of shas) {
      if (!(await isBoardCommit(sha))) return waiting('your own commits are not pushed yet, so the board waits');
    }
    const sent = await git(args, repo, { timeout: 60000 });
    if (sent.ok) {
      if (track) await git(['branch', `--set-upstream-to=origin/${now}`, now], repo);
      log(`[history] pushed ${now}`);
      set({ pushed: Date.now(), pushWhy: '' });
    } else {
      const why = (sent.err || sent.out || 'the push did not finish').split('\n').filter(Boolean).slice(-2).join(' ');
      log(`[history] could not push ${now}: ${why}`);
      set({ pushWhy: why });
    }
  }

  // Says why this branch gets no commits, once per reason, and answers whether it does.
  async function allowed() {
    const held = await holdReason();
    if (held !== state.holdWhy) {
      if (held) log(`[history] ${held}`);
      set({ holdWhy: held });
    }
    return !held;
  }

  // One commit, of the board's files only, then pushed.
  async function save(why) {
    if (!repo) return;
    if (busy) { again = true; return; }
    busy = true;
    set({ saving: true });
    try {
      if (!(await allowed())) return;
      await learn();
      const files = await changedFiles();
      if (!files.length) return;                   // nothing of the board's changed
      if (!changedSinceOpen(files)) return;        // only what was already there at open
      const subject = why || what(files) || 'the board';
      const made = await commit(files, subject);
      if (made.ok) {
        log(`[history] ${subject}`);
        baseline = new Map();
        await learn();
        set({ at: Date.now() });
        await push();
      } else if (!/nothing to commit|no changes added/i.test(made.err + made.out)) {
        log(`[history] could not commit: ${made.err || made.out}`);
      }
    } finally {
      busy = false;
      set({ saving: false });
      if (again && !stopped) {
        again = false;
        clearTimeout(timer);
        timer = setTimeout(() => save(), debounce);
      }
    }
  }

  let found = false;
  return {
    get state() { return state; },

    // Turned on or off for this board while it is open, from the board itself (the
    // board file's `"history": "off"`). Off stops the commits at once. On is not a change
    // to the board, so it commits nothing: the next real change does, the same as after
    // opening the board.
    async setSaving(next, why, push = pushing) {
      saving = !!next;
      pushing = !!push;
      clearTimeout(timer);
      if (!found) return;
      if (!saving) return set({ on: false, why: why || 'history is off for this board', pushWhy: '', holdWhy: '' });
      if (!(await find())) return;
      await mark();
      await allowed();
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    async start() {
      if (!(await find())) return;
      found = true;
      // Switched off: the repo has been found, so an existing history can still be listed
      // and gone back to, but nothing is written on its own.
      if (!saving) {
        log('[design book] history is off, so nothing is committed');
        return set({ on: false, why: offWhy() });
      }
      // Opening commits nothing. It used to commit whatever differed as "Design Book:
      // opened", which on the first open of a board was the whole board, on whatever
      // branch was checked out. Now it only notes how things stand, so the first commit
      // is the first change somebody makes.
      await mark();
      await allowed();
    },

    // Called whenever a board file changes. Held for a moment, because drawing writes a
    // file several times in a few seconds and each of those is not a thing to remember.
    touched() {
      if (stopped || !saving || !state.on) return;
      clearTimeout(timer);
      timer = setTimeout(() => save(), debounce);
    },

    // The board's commits, newest first.
    async list() {
      if (!state.on) return { ok: false, why: state.why, commits: [] };
      const only = owned();
      if (!only.length) return { ok: true, branch, commits: [] };
      const out = await git([
        'log', `-${MOST}`, '--no-merges',
        '--pretty=format:%H%x00%h%x00%s%x00%cr%x00%an',
        '--', ...only
      ], repo);
      if (!out.ok) return { ok: false, why: out.err || 'could not read the history', commits: [] };
      const commits = (out.out || '').split('\n').filter(Boolean).map(line => {
        const [sha, short, subject, when, who] = line.split('\0');
        return { sha, short, subject, when, who };
      });
      return { ok: true, branch, commits };
    },

    // What a commit did to the board, for the person deciding whether it is the one.
    async files(sha) {
      if (!state.on || !/^[0-9a-f]{7,40}$/i.test(sha)) return [];
      const only = owned();
      if (!only.length) return [];
      const out = await git(['show', '--name-only', '-z', '--pretty=format:', sha, '--', ...only], repo, { keep: true });
      return (out.out || '').split('\0').filter(Boolean);
    },

    // Put the board back to how it was at a commit.
    //
    // Forwards, not backwards: the files from that commit are written over the current
    // ones and committed as a new commit. Nothing is reset, so everything that happened
    // since is still in the history and can be gone back to in exactly the same way.
    async revert(sha) {
      if (!state.on) return { ok: false, why: state.why };
      if (!/^[0-9a-f]{7,40}$/i.test(sha)) return { ok: false, why: 'that is not a commit' };
      if (busy) return { ok: false, why: 'something is already being saved' };
      busy = true;
      set({ saving: true });
      try {
        // Going back commits, so it is held on the same branches saving is.
        if (!(await allowed())) return { ok: false, why: state.holdWhy };
        await learn();
        // Whatever is in the folder right now, committed first, so going back can itself
        // be gone back from.
        const pending = await changedFiles();
        if (pending.length) await commit(pending, what(pending));
        const subject = await git(['log', '-1', '--pretty=format:%s', sha], repo);
        // `checkout <sha> -- <paths>` writes those paths from that commit into the working
        // tree and the index. Only those paths: nothing else in the checkout is touched,
        // and the branch does not move.
        // Only the board's paths that commit actually holds: naming one it does not have
        // makes git refuse the whole checkout, the same way an empty folder did above.
        const held = await git(['ls-tree', '-r', '--name-only', '-z', sha, '--', ...owned()], repo, { keep: true });
        const files = (held.out || '').split('\0').filter(f => f && !junk(f));
        if (!files.length) return { ok: false, why: 'that commit holds none of the board' };
        const back = await git(['checkout', sha, '--', ...files], repo);
        if (!back.ok) return { ok: false, why: back.err || 'could not read that commit' };
        const name = `back to ${sha.slice(0, 7)} ${subject.out || ''}`.trim();
        const after = await changedFiles();
        const made = after.length ? await commit(after, name) : { ok: false, err: 'nothing to commit' };
        if (!made.ok && !/nothing to commit/i.test(made.err + made.out)) {
          return { ok: false, why: made.err || made.out };
        }
        log(`[history] back to ${sha.slice(0, 7)}`);
        baseline = new Map();
        await learn();
        set({ at: Date.now() });
        if (made.ok) await push();
        return { ok: true, at: sha.slice(0, 7) };
      } finally {
        busy = false;
        set({ saving: false });
      }
    },

    stop() { stopped = true; clearTimeout(timer); listeners.clear(); }
  };
}
