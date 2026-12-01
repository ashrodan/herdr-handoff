// Names and paths that other programs decide. Each rule was checked against
// the real program (see SPEC.md, Spike results).

// Claude Code's project folder for a cwd: every non-alphanumeric becomes '-'.
export const claudeSlug = (cwd) => String(cwd).replace(/[^a-zA-Z0-9]/g, '-');

// omp's session folder for a cwd: under home, '-' + the relative path with
// '/' as '-'; elsewhere '--' + the absolute path with '/' as '-' + '--'.
export function ompFolder(cwd, home) {
  const c = String(cwd).replace(/\/+$/, '');
  const h = String(home).replace(/\/+$/, '');
  if (c.startsWith(h + '/')) return '-' + c.slice(h.length + 1).replace(/\//g, '-');
  return '-' + c.replace(/\//g, '-') + '--';
}

// The shipped Herdr `worktree` mod's folder name for a branch.
export const branchSlug = (branch) => String(branch).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');

export const worktreePath = (home, repo, branch) => `${home}/.herdr/worktrees/${repo}/${branchSlug(branch)}`;

// Two origin URLs name the same repository: compare host and path, ignoring
// scheme, user, a trailing .git and a trailing slash.
export function normalizeRemote(url) {
  if (!url) return null;
  let u = String(url).trim();
  const scp = u.match(/^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/); // git@github.com:a/b.git
  if (scp && !/^[a-z]+:\/\//i.test(u)) u = `${scp[1]}/${scp[2]}`;
  else u = u.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  u = u.replace(/:\d+\//, '/'); // ssh://host:22/path
  return u.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
}

export const sameRemote = (a, b) => !!a && !!b && normalizeRemote(a) === normalizeRemote(b);

// A short, stable key for one handoff: same source, branch and target, same key.
export function runKey({ fromMachine, dir, branch, to }) {
  let h = 0x811c9dc5;
  for (const ch of `${fromMachine || 'here'}|${dir}|${branch}|${to}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `${branchSlug(branch).slice(0, 40)}-${h.toString(16).padStart(8, '0')}`;
}

// Single-quote a word for sh.
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
