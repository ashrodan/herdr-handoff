import test from 'node:test';
import assert from 'node:assert/strict';
import { noteText } from '../lib/note.js';

const base = {
  from: { machine: 'here', dir: '/Users/a/dev/app', repo: 'app', branch: 'feat/x', head: 'c'.repeat(40), upstream: 'origin/feat/x', ahead: 2, behind: 0, terminal: 't7' },
  to: { machine: 'dai', dir: '/home/u/.herdr/worktrees/app/feat-x' },
  moved: { commits: ['ccccccc work'], staged: ['a.txt'], unstaged: [], untracked: ['c.txt'] },
  at: '2026-11-04T10:00:00Z',
};

test('note names both places, the branch and what moved', () => {
  const t = noteText(base);
  assert.match(t, /^# Handoff: app feat\/x\n/);
  assert.match(t, /from \*\*here\*\* to \*\*dai\*\*/);
  assert.match(t, /`\/home\/u\/.herdr\/worktrees\/app\/feat-x`/);
  assert.match(t, /origin\/feat\/x: 2 ahead, 0 behind/);
  assert.match(t, /Staged: \n- `a.txt`/);
  assert.match(t, /Unstaged: none/);
  assert.match(t, /did \*\*not\*\* move/);
  assert.match(t, /not moved: this note is all the context/);
  assert.doesNotMatch(t, /## Task/);
});

test('note includes PR, task and screen; fences survive backticks in the screen', () => {
  const t = noteText({ ...base, resumed: true, pr: { number: 12, title: 'Fix', state: 'OPEN', url: 'https://x/12' }, task: 'Finish the tests', screen: 'line\n```js\ncode\n```\n' });
  assert.match(t, /#12 Fix \(OPEN\) https:\/\/x\/12/);
  assert.match(t, /## Task\n\nFinish the tests/);
  assert.match(t, /resumed/);
  assert.match(t, /````\nline\n```js\ncode\n```\n````/);
});
