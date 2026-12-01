import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, targetMachine, main } from '../lib/cli.js';
import { agentLaunch, placeSession, agentKind, TASK } from '../lib/agent.js';

test('parseArgs: values, flags, --k=v, note-only wins over resume', () => {
  const o = parseArgs(['send', '--from', '.', '--to=dai', '--resume', '--agent', 'omp', '--note-only', '-n', '5']);
  assert.deepEqual(o._, ['send']);
  assert.equal(o.from, '.');
  assert.equal(o.to, 'dai');
  assert.equal(o.agent, 'omp');
  assert.equal(o.resume, false);
  assert.equal(o.n, '5');
  assert.throws(() => parseArgs(['--bogus']), /unknown option --bogus/);
  assert.throws(() => parseArgs(['--to']), /needs a value/);
});

test('targetMachine: here/local/empty mean this computer', () => {
  assert.equal(targetMachine('here'), null);
  assert.equal(targetMachine('local'), null);
  assert.equal(targetMachine(''), null);
  assert.equal(targetMachine('dai'), 'dai');
});

test('main: usage, unknown command, missing --from', async () => {
  const lines = [];
  const io = { out: (s) => lines.push(s), err: (s) => lines.push(s) };
  assert.equal(await main([], io), 2);
  assert.equal(await main(['--help'], io), 0);
  assert.equal(await main(['nope'], io), 2);
  assert.equal(await main(['plan', '--to', 'dai'], io), 1);
  assert.ok(lines.some((l) => /--from <dir> is required/.test(l)));
  assert.equal(await main(['send', '--from', '.', '--to', 'dai', '--push'], io), 1);
});

test('agentLaunch per agent', () => {
  const session = { kind: 'claude', id: 'abc' };
  assert.deepEqual(agentLaunch('claude', { resume: true, session }), { argv: ['claude', '--resume', 'abc'], task: TASK });
  assert.deepEqual(agentLaunch('claude', { resume: false, session }).argv, ['claude']);
  assert.deepEqual(agentLaunch('omp', { resume: true, session: {}, sessionFile: '/s.jsonl' }).argv, ['omp', '--resume', '/s.jsonl']);
  assert.deepEqual(agentLaunch('none', {}), { argv: null, task: null });
  assert.throws(() => agentLaunch('vim', {}), /unknown agent/);
  assert.equal(agentKind('claude-code'), 'claude');
  assert.equal(agentKind('zsh'), null);
});

test('placeSession: claude unchanged under the new slug; omp header cwd rewritten', () => {
  const where = { home: '/home/u', worktree: '/home/u/.herdr/worktrees/app/x' };
  const c = placeSession({ kind: 'claude', id: 'id1', file: '/Users/a/.claude/projects/-a/id1.jsonl' }, Buffer.from('{"cwd":"/old"}\n'), where);
  assert.equal(c.file, '/home/u/.claude/projects/-home-u--herdr-worktrees-app-x/id1.jsonl');
  assert.equal(c.buf.toString(), '{"cwd":"/old"}\n');
  const omp = Buffer.from('{"type":"title","v":1}\n{"type":"session","version":3,"id":"x","cwd":"/tmp/o1"}\n{"type":"message","cwd":"/tmp/o1"}\n');
  const o = placeSession({ kind: 'omp', id: 'x', file: '/Users/a/.omp/agent/sessions/--tmp-o1--/T_x.jsonl' }, omp, where);
  assert.equal(o.file, '/home/u/.omp/agent/sessions/-.herdr-worktrees-app-x/T_x.jsonl');
  const lines = o.buf.toString().split('\n');
  assert.equal(JSON.parse(lines[1]).cwd, where.worktree);
  assert.equal(lines[2], '{"type":"message","cwd":"/tmp/o1"}');
});

test('describeTerminal reads the agent from hc get status.app and the tab label', async () => {
  const { describeTerminal } = await import('../lib/agent.js');
  const t = describeTerminal({ address: 'dai/t4', status: { app: 'claude-code', state: 'done' }, foreground: { name: '2.1.318', pid: 7, cwd: '/w' }, labels: { 'herdr.tab': 'tb1', 'herdr.space': 'sp1' } });
  assert.deepEqual(t, { address: 'dai/t4', kind: 'claude', pid: 7, cwd: '/w', tab: 'tb1', space: 'sp1', where: null });
});

test('eventWriter: JSON lines, file reset on start, no-op without a file', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { eventWriter } = await import('../lib/cli.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hh-ev-')), 'ev.jsonl');
  fs.writeFileSync(f, 'old\n');
  const w = eventWriter(f);
  w({ step: 'base', title: 'Base' });
  w({ step: 'base', title: 'Base', done: true });
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].done, true);
  assert.equal(typeof lines[0].at, 'number');
  eventWriter(undefined)({ step: 'x' });
  fs.rmSync(path.dirname(f), { recursive: true });
});
