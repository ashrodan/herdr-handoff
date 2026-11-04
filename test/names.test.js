import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeSlug, ompFolder, branchSlug, worktreePath, normalizeRemote, sameRemote, runKey, shq } from '../lib/names.js';

test('claudeSlug: every non-alphanumeric becomes -', () => {
  assert.equal(claudeSlug('/home/exedev/hh-spike-s1'), '-home-exedev-hh-spike-s1');
  assert.equal(claudeSlug('/private/tmp/hh-spike/s1'), '-private-tmp-hh-spike-s1');
  assert.equal(claudeSlug('/home/exedev/.herdr/worktrees/a/b_c'), '-home-exedev--herdr-worktrees-a-b-c');
});

test('ompFolder: home-relative and absolute forms (seen in ~/.omp/agent/sessions)', () => {
  assert.equal(ompFolder('/home/exedev/hh-spike-o1', '/home/exedev'), '-hh-spike-o1');
  assert.equal(ompFolder('/Users/a/.herdr/worktrees/dash/x', '/Users/a'), '-.herdr-worktrees-dash-x');
  assert.equal(ompFolder('/Users/a/dev/ccare-shop', '/Users/a/'), '-dev-ccare-shop');
  assert.equal(ompFolder('/private/tmp/hh-spike/o1', '/Users/a'), '--private-tmp-hh-spike-o1--');
});

test('branchSlug matches the worktree mod', () => {
  assert.equal(branchSlug('feat/cli'), 'feat-cli');
  assert.equal(branchSlug('ash/DAS-278 enrich!'), 'ash-DAS-278-enrich');
  assert.equal(branchSlug('/x/'), 'x');
  assert.equal(worktreePath('/home/u', 'repo', 'a/b'), '/home/u/.herdr/worktrees/repo/a-b');
});

test('normalizeRemote: ssh, scp and https forms of one repo are equal', () => {
  const forms = ['git@github.com:Owner/Repo.git', 'https://github.com/owner/repo', 'https://user@github.com/owner/repo.git/', 'ssh://git@github.com:22/owner/repo.git'];
  for (const f of forms) assert.equal(normalizeRemote(f), 'github.com/owner/repo', f);
  assert.ok(sameRemote(forms[0], forms[1]));
  assert.ok(!sameRemote('git@github.com:owner/repo.git', 'git@github.com:owner/other.git'));
  assert.ok(!sameRemote(null, null));
  assert.equal(normalizeRemote('/srv/git/repo.git'), '/srv/git/repo');
});

test('runKey is stable and differs by target', () => {
  const a = runKey({ fromMachine: null, dir: '/x', branch: 'feat/a', to: 'dai' });
  assert.equal(a, runKey({ fromMachine: null, dir: '/x', branch: 'feat/a', to: 'dai' }));
  assert.notEqual(a, runKey({ fromMachine: null, dir: '/x', branch: 'feat/a', to: 'ar' }));
  assert.match(a, /^feat-a-[0-9a-f]{8}$/);
});

test('shq quotes for sh', () => {
  assert.equal(shq("it's"), `'it'\\''s'`);
  assert.equal(shq('a b'), `'a b'`);
});
