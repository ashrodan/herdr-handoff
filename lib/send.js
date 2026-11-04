// Do the plan. Every step checks what is already there first, so a re-run
// after a failure or a kill finishes the job without duplicates.
import os from 'node:os';
import { run, sh, out, hostName } from './host.js';
import { git } from './facts.js';
import { getFile, putFile, exists, remove, sha256 } from './transfer.js';
import { placeSession } from './agent.js';
import { noteText } from './note.js';
import { runKey, sameRemote } from './names.js';
import { appendLog, readRun, writeRun } from './log.js';

// Snapshot the index and the working tree as two commits on top of HEAD.
// Uses a copy of the index, so the real index and files are not touched.
// Ignored files are left out by `git add -A`; .herdr-handoff/ always is.
const SNAPSHOT = `set -e
export GIT_AUTHOR_NAME=herdr-handoff GIT_AUTHOR_EMAIL=herdr-handoff@localhost GIT_COMMITTER_NAME=herdr-handoff GIT_COMMITTER_EMAIL=herdr-handoff@localhost
G="git --no-optional-locks -c core.fsmonitor=false"
I=$($G write-tree)
tmp="$($G rev-parse --path-format=absolute --git-path "handoff-index-$1")"
cp "$($G rev-parse --path-format=absolute --git-path index)" "$tmp" 2>/dev/null || rm -f "$tmp"
GIT_INDEX_FILE="$tmp" $G add -A
GIT_INDEX_FILE="$tmp" $G rm -r -q --cached --ignore-unmatch .herdr-handoff >/dev/null
W=$(GIT_INDEX_FILE="$tmp" $G write-tree)
rm -f "$tmp"
if [ "$2" = commit ]; then
  CI=$(echo "handoff: index" | $G commit-tree "$I" -p HEAD)
  CW=$(echo "handoff: working tree" | $G commit-tree "$W" -p "$CI")
  $G update-ref "refs/handoff/$1/wip" "$CW"
  echo "$I $W $CI $CW"
else
  echo "$I $W $($G rev-parse 'HEAD^{tree}')"
fi`;

const trees = async (host, dir, key, mode) => (await sh(host, SNAPSHOT, [key, mode], { cwd: dir, check: true })).text.trim().split(' ');

export async function send(p, emit = () => {}) {
  const { srcHost, tgtHost, src, tgt, o, term, session, launch } = p;
  const to = hostName(tgtHost);
  const key = runKey({ fromMachine: srcHost.machine, dir: src.top, branch: src.branch, to });
  const state = await readRun(key);
  const result = { key, source: { machine: hostName(srcHost), dir: src.top }, target: { machine: to, worktree: tgt.worktree }, space: null };

  const step = async (id, title, fn) => {
    emit({ step: id, title });
    const detail = await fn();
    emit({ step: id, title, done: true, detail: detail || undefined });
    // Test hook: die right after a step, as a killed process would.
    if (process.env.HERDR_HANDOFF_DIE_AFTER === id) process.kill(process.pid, 'SIGKILL');
  };
  const tg = (cwd, args, opts = {}) => run(tgtHost, ['git', ...args], { cwd, check: true, timeout: 600, ...opts });

  // 2. Base clone.
  let base = tgt.base;
  await step('base', 'base clone', async () => {
    if (base) return `${base} (${tgt.baseFrom})`;
    base = tgt.newBase;
    if (tgt.canClone) {
      await run(tgtHost, ['git', 'clone', src.origin, base], { check: true, timeout: 600, env: { GIT_TERMINAL_PROMPT: '0' } });
      const have = (await run(tgtHost, ['git', 'cat-file', '--batch-check'], { cwd: base, input: src.history.join('\n') + '\n' })).text;
      tgt.prereq = src.history.find((c) => have.includes(`${c} commit`)) || null;
      return `cloned ${src.origin}`;
    }
    await tg(undefined, ['init', '-q', base]);
    if (src.origin) await tg(base, ['remote', 'add', 'origin', src.origin]);
    return `new repo ${base}`;
  });
  const baseCommon = await out(tgtHost, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: base });

  // 3. Snapshot and bundle on the source, send, fetch on the target.
  let snap;
  await step('bundle', 'bundle commits and uncommitted work', async () => {
    const [I, W, CI, CW] = await trees(srcHost, src.top, key, 'commit');
    snap = { I, W, CI, CW };
    const file = `${src.common}/handoff-${key}.bundle`;
    const args = ['bundle', 'create', '-q', file, `refs/heads/${src.branch}`, `refs/handoff/${key}/wip`];
    if (tgt.prereq) args.push(`^${tgt.prereq}`);
    await run(srcHost, ['git', ...args], { cwd: src.top, check: true, timeout: 600 });
    snap.bundle = await getFile(srcHost, file);
    await remove(srcHost, file);
    await run(srcHost, ['git', 'update-ref', '-d', `refs/handoff/${key}/wip`], { cwd: src.top });
    return `${(snap.bundle.length / 1024).toFixed(0)} KiB`;
  });

  await step('fetch', `send to ${to} and fetch`, async () => {
    const file = `${baseCommon}/handoff-${key}.bundle`;
    await putFile(tgtHost, file, snap.bundle, { onChunk: (n, total) => emit({ step: 'fetch', title: `sent ${n} of ${total} bytes`, progress: n / total }) });
    try {
      await tg(base, ['bundle', 'verify', '-q', file]);
      // A bundle leaves out a ref whose commit the target already has (the branch tip on a re-run).
      const heads = (await tg(base, ['bundle', 'list-heads', file])).text;
      const specs = [`+refs/handoff/${key}/wip:refs/handoff/${key}/wip`];
      if (heads.includes(` refs/heads/${src.branch}\n`)) specs.push(`+refs/heads/${src.branch}:refs/handoff/${src.branch}`);
      await tg(base, ['fetch', '-q', '--no-tags', file, ...specs]);
      if (specs.length === 1) await tg(base, ['update-ref', `refs/handoff/${src.branch}`, src.head]);
    } finally { await remove(tgtHost, file); }
    const cur = (await run(tgtHost, ['git', 'rev-parse', '--verify', '-q', `refs/heads/${src.branch}`], { cwd: base })).text.trim();
    if (!cur) await tg(base, ['branch', src.branch, `refs/handoff/${src.branch}`]);
    else if (cur !== src.head) {
      const ff = (await run(tgtHost, ['git', 'merge-base', '--is-ancestor', cur, src.head], { cwd: base })).code === 0;
      if (!ff) throw new Error(`${src.branch} on ${to} has commits the source does not have`);
      if (tgt.worktreeState === 'ours') await tg(tgt.worktree, ['merge', '-q', '--ff-only', `refs/handoff/${src.branch}`]);
      else await tg(base, ['branch', '-f', src.branch, `refs/handoff/${src.branch}`]);
    }
    // Track the same upstream when the target's origin is the same repository.
    const tOrigin = (await run(tgtHost, ['git', 'config', '--get', 'remote.origin.url'], { cwd: base })).text.trim();
    if (src.upstream?.startsWith('origin/') && sameRemote(tOrigin, src.origin)) {
      await tg(base, ['config', `branch.${src.branch}.remote`, 'origin']);
      await tg(base, ['config', `branch.${src.branch}.merge`, `refs/heads/${src.upstream.slice(7)}`]);
    }
    return cur === src.head ? `${src.branch} already at ${src.head.slice(0, 8)}` : `${src.branch} → ${src.head.slice(0, 8)}`;
  });

  // 4. Worktree.
  await step('worktree', 'worktree', async () => {
    const isOurs = (await run(tgtHost, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: tgt.worktree }).catch(() => ({ text: '' }))).text.trim() === src.branch;
    if (isOurs) return `reused ${tgt.worktree}`;
    await tg(base, ['worktree', 'add', '-q', tgt.worktree, src.branch]);
    return tgt.worktree;
  });

  // 5. Uncommitted state, then compare trees with the source.
  await step('state', 'uncommitted work', async () => {
    let [I, W, H] = await trees(tgtHost, tgt.worktree, key, 'read');
    let applied = false;
    if (I !== snap.I || W !== snap.W) {
      if (I !== H || W !== H) throw new Error(`${tgt.worktree} on ${to} already has other uncommitted changes; nothing was overwritten`);
      await tg(tgt.worktree, ['read-tree', '--reset', '-u', snap.CW]);
      await tg(tgt.worktree, ['read-tree', snap.CI]);
      [I, W] = await trees(tgtHost, tgt.worktree, key, 'read');
      applied = true;
    }
    await run(tgtHost, ['git', 'update-ref', '-d', `refs/handoff/${key}/wip`], { cwd: base });
    if (I !== snap.I) throw new Error(`the index on ${to} differs from the source (${I.slice(0, 8)} ≠ ${snap.I.slice(0, 8)})`);
    if (W !== snap.W) throw new Error(`the working tree on ${to} differs from the source (${W.slice(0, 8)} ≠ ${snap.W.slice(0, 8)}): check its ignore rules`);
    return `${applied ? 'applied' : 'already there'}; index ${I.slice(0, 8)} and working tree ${W.slice(0, 8)} match the source`;
  });

  // 9a. Stop the source agent before its conversation is copied.
  if (o.stopLocal && term) await step('stop', `stop ${term.address}`, async () => (await run({ machine: null }, ['hc', 'interrupt', term.address])).text.trim());

  // 6. Conversation.
  let resumed = false;
  if (o.resume && session) await step('session', `copy the ${session.kind} conversation`, async () => {
    const placed = placeSession(session, await getFile(srcHost, session.file), { home: tgt.home, worktree: tgt.worktree });
    const there = (await sh(tgtHost, 'test -f "$1" && (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1")', [placed.file])).text.split(/\s/)[0];
    resumed = true;
    if (there === sha256(placed.buf)) return `already at ${placed.file}`;
    await putFile(tgtHost, placed.file, placed.buf);
    return placed.file;
  });

  // 7. Note.
  await step('note', 'NOTE.md', async () => {
    const pr = await run(srcHost, ['gh', 'pr', 'view', '--json', 'number,title,state,url'], { cwd: src.top, timeout: 20 })
      .then((r) => (r.code === 0 ? JSON.parse(r.text) : null), () => null);
    const screen = term ? (await run({ machine: null }, ['hc', 'read', term.address, '--lines', '80']).catch(() => null))?.text : null;
    const text = noteText({
      from: { machine: srcHost.machine || os.hostname().split('.')[0], dir: src.top, repo: src.repo, branch: src.branch, head: src.head, upstream: src.upstream, ahead: src.ahead, behind: src.behind, terminal: term?.address },
      to: { machine: tgtHost.machine || os.hostname().split('.')[0], dir: tgt.worktree },
      moved: { commits: src.commits, staged: src.changes.staged, unstaged: src.changes.unstaged, untracked: src.changes.untracked },
      pr, screen, task: o.task, resumed, at: new Date().toISOString(),
    });
    await putFile(tgtHost, `${tgt.worktree}/.herdr-handoff/NOTE.md`, Buffer.from(text));
    await sh(tgtHost, 'x=$(git rev-parse --path-format=absolute --git-path info/exclude) && mkdir -p "$(dirname "$x")" && touch "$x" && (grep -qx ".herdr-handoff/" "$x" || echo ".herdr-handoff/" >> "$x")', [], { cwd: tgt.worktree, check: true });
    return `${text.length} bytes${pr ? `, PR #${pr.number}` : ''}`;
  });

  // 8. Space.
  await step('space', `space on ${to}`, async () => {
    if (state.space) {
      const ls = JSON.parse((await run({ machine: null }, ['herdr-app', 'ls'], { check: true })).text);
      if (ls.spaces.some((s) => s.id === state.space.space)) { result.space = state.space; return `already open: ${state.space.space}`; }
    }
    const args = ['do', 'space.new', '--folder', tgt.worktree, '--tab', 'handoff'];
    if (tgtHost.machine) args.push('--machine', tgtHost.machine);
    if (o.name) args.push('--name', o.name);
    if (launch.argv) args.push('--argv', JSON.stringify(launch.argv), '--task', launch.task);
    const r = await run({ machine: null }, ['herdr-app', ...args]);
    const made = JSON.parse(r.text || '{}');
    if (r.code !== 0 || made.error) throw new Error(`space.new failed: ${made.error || r.err}`);
    result.space = made;
    await writeRun(key, { ...state, space: made });
    return `${made.space}, terminal ${made.terminal}`;
  });

  // 9b. Mark the old tab.
  if (!o.keepLocal && term?.tab) await step('mark', 'rename the source tab', async () => {
    const id = srcHost.machine ? `${srcHost.machine}/${term.tab}` : term.tab;
    await run({ machine: null }, ['herdr-app', 'do', 'tab.rename', '--id', id, '--name', `→ ${to}`], { check: true });
    return `→ ${to}`;
  });

  // 10. Log.
  await step('log', 'log the handoff', async () => {
    await appendLog({ at: new Date().toISOString(), key, repo: src.repo, branch: src.branch, head: src.head, from: hostName(srcHost), dir: src.top, to,
      worktree: tgt.worktree, space: result.space?.space ?? null, terminal: result.space?.terminal ?? null, agent: p.agent, resumed });
    await writeRun(key, { ...state, space: result.space, done: new Date().toISOString() });
    return 'log.jsonl';
  });
  return result;
}
