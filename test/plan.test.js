import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, formatPlan } from '../lib/plan.js';

const HEAD = 'c'.repeat(40);
const src = (over = {}) => ({
  machine: null, top: '/Users/a/dev/app', common: '/Users/a/dev/app/.git', repo: 'app', origin: 'git@github.com:o/app.git',
  branch: 'feat/x', head: HEAD, upstream: 'origin/feat/x', ahead: 1, behind: 0, commits: ['ccccccc work'],
  changes: { staged: ['a.txt'], unstaged: ['b.txt'], untracked: ['c.txt'], unmerged: [], clean: false },
  ignored: ['.env'], busy: [], submodules: false, ...over,
});
const tgt = (over = {}) => ({
  machine: 'dai', home: '/home/u', worktree: '/home/u/.herdr/worktrees/app/feat-x', base: '/home/u/app', baseFrom: 'found',
  prereq: 'b'.repeat(40), branchSha: null, branchCheckedOut: null, worktreeState: 'absent', agentLogin: true, ...over,
});
const opts = (over = {}) => ({ agent: 'claude', launch: { argv: ['claude'], task: 'Read .herdr-handoff/NOTE.md and continue the work.' }, ...over });
const ids = (p) => p.steps.map((s) => s.id);

test('existing base: incremental bundle, all steps, nothing refused', () => {
  const p = buildPlan(src(), tgt(), opts({ terminal: 't7', tab: 'tb1' }));
  assert.equal(p.ok, true);
  assert.deepEqual(ids(p), ['base', 'bundle', 'fetch', 'worktree', 'state', 'note', 'space', 'mark', 'log']);
  assert.match(p.steps[1].cmds.at(-1), /\^bbbbbbbbbbbb$/);
  assert.match(p.steps.find((s) => s.id === 'space').cmds[0], /--machine 'dai' .*--argv '\["claude"\]' --task/);
  assert.deepEqual(p.source.ignored, ['.env']);
  assert.ok(p.warn.some((w) => w.includes('ignored files stay here: .env')));
  assert.ok(p.writes.some((w) => w.startsWith('dai: /home/u/.herdr/worktrees/app/feat-x')));
});

test('no base: clone when the target can read origin, else init from a full bundle', () => {
  const clone = buildPlan(src(), tgt({ base: null, newBase: '/home/u/dev/app', canClone: true, prereq: null }), opts());
  assert.match(clone.steps[0].title, /^Clone git@github.com:o\/app.git into \/home\/u\/dev\/app/);
  assert.match(clone.steps[1].title, /full history/);
  const init = buildPlan(src({ origin: null }), tgt({ base: null, newBase: '/home/u/app', canClone: null, prereq: null }), opts());
  assert.match(init.steps[0].title, /^Make a new repo at \/home\/u\/app/);
  assert.equal(init.target.base, '/home/u/app');
});

test('clean source skips the state step; keep-local skips the rename', () => {
  const p = buildPlan(src({ changes: { staged: [], unstaged: [], untracked: [], unmerged: [], clean: true } }), tgt(), opts({ tab: 'tb1', keepLocal: true }));
  assert.ok(!ids(p).includes('state'));
  assert.ok(!ids(p).includes('mark'));
});

test('refusals', () => {
  const r = (s, t, o) => buildPlan(src(s), tgt(t), opts(o)).refuse.join('\n');
  assert.match(r({ branch: null }), /detached HEAD/);
  assert.match(r({ changes: { staged: [], unstaged: [], untracked: [], unmerged: ['x'], clean: false } }), /unmerged paths/);
  assert.match(r({ busy: ['MERGE_HEAD'] }), /in progress/);
  assert.match(r({}, { branchCheckedOut: '/home/u/app' }), /already checked out on dai at \/home\/u\/app/);
  assert.match(r({}, { worktreeState: 'taken' }), /already exists on dai/);
  assert.match(r({}, { branchSha: 'd'.repeat(40), branchIsAncestor: false }), /commits the source does not have/);
  assert.match(r({ machine: 'dai' }, {}), /both dai/);
  assert.match(r({}, {}, { agent: 'codex', resume: true }), /codex/);
  assert.equal(r({}, { branchSha: 'd'.repeat(40), branchIsAncestor: true }), '');
  assert.equal(r({}, { branchCheckedOut: '/home/u/.herdr/worktrees/app/feat-x', worktreeState: 'ours' }), '');
});

test('fast-forward of an existing target branch is shown', () => {
  const p = buildPlan(src(), tgt({ branchSha: 'd'.repeat(40), branchIsAncestor: true }), opts());
  assert.match(p.steps.find((s) => s.id === 'fetch').cmds[1], /branch -f feat\/x .*fast-forward/);
});

test('resume adds the session step and its write', () => {
  const session = { kind: 'claude', id: '5e4625c0-3dbd-4e58-a1d8-5eeba2ba9559', file: '/Users/a/.claude/projects/x/5e.jsonl' };
  const p = buildPlan(src(), tgt(), opts({ resume: true, session, sessionTarget: '/home/u/.claude/projects/y/5e.jsonl' }));
  assert.ok(ids(p).includes('session'));
  assert.equal(p.target.resume, true);
  assert.ok(p.writes.includes('dai: /home/u/.claude/projects/y/5e.jsonl'));
  const none = buildPlan(src(), tgt(), opts({ resume: true }));
  assert.ok(none.warn.some((w) => /no claude conversation found/.test(w)));
});

test('a logged-out target agent is a warning, not a refusal', () => {
  const p = buildPlan(src(), tgt({ agentLogin: false }), opts());
  assert.equal(p.ok, true);
  assert.ok(p.warn.some((w) => /not logged in on dai/.test(w)));
});

test('formatPlan names the files and says nothing changed', () => {
  const text = formatPlan(buildPlan(src(), tgt(), opts()));
  for (const s of ['Staged (1):', 'a.txt', 'Untracked (moves) (1):', 'Ignored (stays) (1):', 'Nothing was changed']) assert.ok(text.includes(s), s);
});
