// Read what a handoff needs to know, from the source and the target.
// Nothing here changes either machine.
import path from 'node:path';
import { run, sh, out, homeOf } from './host.js';
import { READ, parseStatusV2, summarizeStatus, parseWorktrees, presentObjects } from './gitparse.js';
import { sameRemote, worktreePath } from './names.js';

export const git = (host, cwd, args, opts = {}) => run(host, ['git', ...READ, ...args], { cwd, ...opts });
const gitOut = async (host, cwd, args) => {
  const r = await git(host, cwd, args);
  return r.code === 0 ? r.text.trim() : null;
};

// The source checkout: repo, branch, commits and every uncommitted path.
export async function readSource(host, dir) {
  const top = await gitOut(host, dir, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error(`${dir} is not inside a git repository`);
  const [common, gitDir] = (await out(host, ['git', ...READ, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], { cwd: top })).split('\n');
  const repo = common.endsWith('/.git') ? path.posix.basename(path.posix.dirname(common)) : path.posix.basename(common).replace(/\.git$/, '');
  const status = parseStatusV2((await git(host, top, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { check: true })).text);
  const origin = await gitOut(host, top, ['config', '--get', 'remote.origin.url']);
  const upstreamSha = status.upstream ? await gitOut(host, top, ['rev-parse', '--verify', '-q', '@{u}']) : null;
  const range = status.upstream && upstreamSha ? ['@{u}..HEAD'] : ['-n', '10', 'HEAD'];
  const log = status.head ? await gitOut(host, top, ['log', '--format=%h %s', '-n', '30', ...range]) : '';
  // Commits a target may already have, newest first: first-parent history, then the upstream.
  const history = status.head ? (await gitOut(host, top, ['rev-list', '--first-parent', '-n', '400', 'HEAD']) || '').split('\n').filter(Boolean) : [];
  const roots = status.head ? (await gitOut(host, top, ['rev-list', '--max-parents=0', 'HEAD']) || '').split('\n').filter(Boolean) : [];
  const ignored = ((await gitOut(host, top, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'])) || '')
    .split('\0').filter(Boolean).filter((p) => !p.startsWith('.herdr-handoff'));
  const busy = (await sh(host, 'cd "$1" && for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply BISECT_LOG; do [ -e "$f" ] && echo "$f"; done; true', [gitDir])).text.split('\n').filter(Boolean);
  const submodules = (await sh(host, 'test -f "$1/.gitmodules"', [top])).code === 0;
  return {
    machine: host.machine, dir, top, common, gitDir, repo, origin,
    branch: status.branch, head: status.head, upstream: status.upstream, upstreamSha,
    ahead: status.ahead, behind: status.behind,
    commits: log ? log.split('\n') : [],
    history: upstreamSha && !history.includes(upstreamSha) ? [...history, upstreamSha] : history,
    roots,
    changes: summarizeStatus(status),
    ignored, busy, submodules,
  };
}

// Which repo checkouts the target has, with their origin URLs.
const CANDIDATES = `
for d in "$HOME"/* "$HOME"/dev/* "$HOME"/.herdr/worktrees/"$1"/*; do
  [ -e "$d/.git" ] || continue
  c=$(git -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || continue
  u=$(git -C "$d" config --get remote.origin.url 2>/dev/null)
  printf '%s\\t%s\\t%s\\n' "$d" "$c" "$u"
done; true`;

// The target: a base clone (if any), the worktree folder, what is already there.
export async function readTarget(host, src, opts = {}) {
  const home = await homeOf(host);
  const wt = worktreePath(home, src.repo, src.branch);
  const t = { machine: host.machine, home, worktree: wt, base: null, baseFrom: null, newBase: null, prereq: null,
    branchSha: null, branchCheckedOut: null, worktreeState: 'absent', canClone: null, agentLogin: null };

  let candidates = [];
  if (opts.base) {
    candidates = [{ dir: opts.base, common: null, url: null, forced: true }];
  } else {
    const r = await sh(host, CANDIDATES, [src.repo]);
    const seen = new Set();
    for (const line of r.text.split('\n').filter(Boolean)) {
      const [dir, common, url] = line.split('\t');
      if (seen.has(common)) continue;
      seen.add(common);
      const main = common.endsWith('/.git') ? path.posix.dirname(common) : dir;
      if (src.origin ? sameRemote(url, src.origin) : (!url && path.posix.basename(main) === src.repo)) candidates.push({ dir: main, common, url });
    }
    candidates.sort((a, b) => (path.posix.basename(b.dir) === src.repo) - (path.posix.basename(a.dir) === src.repo));
  }

  // A base must share history with the source (same root commit).
  for (const c of candidates) {
    const r = await git(host, c.dir, ['cat-file', '--batch-check'], { input: src.roots.join('\n') + '\n' });
    if (r.code === 0 && src.roots.some((x) => presentObjects(r.text).has(x))) { t.base = c.dir; t.baseFrom = c.forced ? 'given' : 'found'; break; }
    if (c.forced) throw new Error(`--base ${c.dir} on ${host.machine || 'here'} is not a clone of ${src.repo}`);
  }

  if (t.base) {
    const have = presentObjects((await git(host, t.base, ['cat-file', '--batch-check'], { input: src.history.join('\n') + '\n' })).text);
    t.prereq = src.history.find((c) => have.has(c)) || null;
    t.branchSha = await gitOut(host, t.base, ['rev-parse', '--verify', '-q', `refs/heads/${src.branch}`]);
    const wts = parseWorktrees((await git(host, t.base, ['worktree', 'list', '--porcelain'])).text);
    const holder = wts.find((w) => w.branch === src.branch);
    if (holder) t.branchCheckedOut = holder.path;
    if (wts.some((w) => w.path === wt)) t.worktreeState = holder?.path === wt ? 'ours' : 'other';
  } else {
    const dev = (await sh(host, 'test -d "$1/dev"', [home])).code === 0;
    t.newBase = `${home}${dev ? '/dev' : ''}/${src.repo}`;
    if ((await sh(host, 'test -e "$1"', [t.newBase])).code === 0) {
      // An empty repo there is the one an earlier, interrupted run made: use it.
      const empty = (await sh(host, 'test -d "$1/.git" && [ -z "$(git -C "$1" for-each-ref --count=1)" ]', [t.newBase])).code === 0;
      if (empty) { t.base = t.newBase; t.baseFrom = 'empty repo from an earlier run'; } else t.newBaseTaken = true;
    }
    if (src.origin) t.canClone = (await run(host, ['git', 'ls-remote', '--heads', src.origin], { timeout: 30, env: { GIT_TERMINAL_PROMPT: '0' } })).code === 0;
  }
  if (t.worktreeState === 'absent' && (await sh(host, 'test -e "$1"', [wt])).code === 0) t.worktreeState = 'taken';
  if (t.worktreeState === 'ours') t.worktreeStatus = summarizeStatus(parseStatusV2((await git(host, wt, ['status', '--porcelain=v2', '-z', '--untracked-files=all'])).text));
  return t;
}

// Is an agent logged in there? Only Claude has a cheap check (`claude auth status`).
export async function agentLogin(host, agent) {
  if (agent !== 'claude') return null;
  const r = await run(host, ['bash', '-lc', 'claude auth status 2>/dev/null'], { timeout: 30 });
  const m = r.text.match(/"loggedIn":\s*(true|false)/);
  return m ? m[1] === 'true' : null;
}

// Source side: is the target's existing branch an ancestor of our HEAD (a fast-forward)?
export async function isAncestor(host, top, sha, head) {
  return (await git(host, top, ['merge-base', '--is-ancestor', sha, head])).code === 0;
}
