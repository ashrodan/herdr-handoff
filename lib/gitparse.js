// Pure parsers for git output.

// git's flags for reading without taking locks or refreshing the index
// (from the herdr-mod skill): reads never change the repo.
export const READ = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false'];

// `git status --porcelain=v2 -z --branch --untracked-files=all` → structured.
// Each entry: { path, orig?, index, worktree, kind } where kind is
// 'changed' | 'renamed' | 'unmerged' | 'untracked' | 'ignored'.
export function parseStatusV2(text) {
  const out = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, entries: [] };
  const parts = String(text).split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith('# ')) {
      const [, key, ...rest] = p.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') out.head = val === '(initial)' ? null : val;
      else if (key === 'branch.head') out.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.upstream') out.upstream = val;
      else if (key === 'branch.ab') {
        const m = val.match(/^\+(\d+) -(\d+)$/);
        if (m) { out.ahead = +m[1]; out.behind = +m[2]; }
      }
      continue;
    }
    const type = p[0];
    if (type === '1') {
      // 1 XY sub mH mI mW hH hI path
      const f = p.split(' ');
      const xy = f[1];
      out.entries.push({ kind: 'changed', index: xy[0], worktree: xy[1], path: f.slice(8).join(' ') });
    } else if (type === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = p.split(' ');
      const xy = f[1];
      out.entries.push({ kind: 'renamed', index: xy[0], worktree: xy[1], path: f.slice(9).join(' '), orig: parts[++i] });
    } else if (type === 'u') {
      const f = p.split(' ');
      out.entries.push({ kind: 'unmerged', index: f[1][0], worktree: f[1][1], path: f.slice(10).join(' ') });
    } else if (type === '?') {
      out.entries.push({ kind: 'untracked', index: '?', worktree: '?', path: p.slice(2) });
    } else if (type === '!') {
      out.entries.push({ kind: 'ignored', index: '!', worktree: '!', path: p.slice(2) });
    }
  }
  return out;
}

// Group status entries the way the plan shows them.
export function summarizeStatus(st) {
  const staged = [], unstaged = [], untracked = [], unmerged = [];
  for (const e of st.entries) {
    if (e.kind === 'unmerged') unmerged.push(e.path);
    else if (e.kind === 'untracked') untracked.push(e.path);
    else if (e.kind !== 'ignored') {
      if (e.index !== '.') staged.push(e.kind === 'renamed' ? `${e.orig} → ${e.path}` : e.path);
      if (e.worktree !== '.') unstaged.push(e.path);
    }
  }
  return { staged, unstaged, untracked, unmerged, clean: !staged.length && !unstaged.length && !untracked.length && !unmerged.length };
}

// `git worktree list --porcelain` → [{ path, head, branch, bare, detached }]
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), head: null, branch: null, bare: false, detached: false }; out.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'bare') cur.bare = true;
    else if (line === 'detached') cur.detached = true;
  }
  return out;
}

// `git cat-file --batch-check` output → the set of object ids that exist.
export function presentObjects(text) {
  const have = new Set();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^([0-9a-f]{40,64}) (commit|tree|blob|tag) \d+$/);
    if (m) have.add(m[1]);
  }
  return have;
}
