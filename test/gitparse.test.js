import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStatusV2, summarizeStatus, parseWorktrees, presentObjects } from '../lib/gitparse.js';

const Z = (...parts) => parts.join('\0') + '\0';

test('parseStatusV2: branch header, ordinary, rename, untracked, unmerged', () => {
  const text = Z(
    '# branch.oid 1111111111111111111111111111111111111111',
    '# branch.head feat/x',
    '# branch.upstream origin/feat/x',
    '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 aaa bbb staged.txt',
    '1 .M N... 100644 100644 100644 aaa aaa unstaged file.txt',
    '1 MM N... 100644 100644 100644 aaa bbb both.txt',
    '2 R. N... 100644 100644 100644 aaa aaa R100 new name.txt', 'old name.txt',
    'u UU N... 100644 100644 100644 100644 a b c conflict.txt',
    '? new dir/untracked.txt',
  );
  const st = parseStatusV2(text);
  assert.equal(st.branch, 'feat/x');
  assert.equal(st.head, '1111111111111111111111111111111111111111');
  assert.equal(st.upstream, 'origin/feat/x');
  assert.deepEqual([st.ahead, st.behind], [2, 1]);
  const s = summarizeStatus(st);
  assert.deepEqual(s.staged, ['staged.txt', 'both.txt', 'old name.txt → new name.txt']);
  assert.deepEqual(s.unstaged, ['unstaged file.txt', 'both.txt']);
  assert.deepEqual(s.untracked, ['new dir/untracked.txt']);
  assert.deepEqual(s.unmerged, ['conflict.txt']);
  assert.equal(s.clean, false);
});

test('parseStatusV2: detached and initial', () => {
  const st = parseStatusV2(Z('# branch.oid (initial)', '# branch.head (detached)'));
  assert.equal(st.branch, null);
  assert.equal(st.head, null);
  assert.equal(summarizeStatus(st).clean, true);
});

test('parseWorktrees', () => {
  const w = parseWorktrees(`worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/x\nHEAD def\ndetached\n\nworktree /w/y\nHEAD 123\nbranch refs/heads/feat/y\n`);
  assert.deepEqual(w.map((x) => [x.path, x.branch, x.detached]), [['/r', 'main', false], ['/w/x', null, true], ['/w/y', 'feat/y', false]]);
});

test('presentObjects keeps only found ids', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual([...presentObjects(`${sha} commit 230\n${'b'.repeat(40)} missing\n`)], [sha]);
});
