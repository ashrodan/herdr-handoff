// .herdr-handoff/NOTE.md: what the new agent reads first. Pure.

const fence = (text) => {
  const ticks = (String(text).match(/`{3,}/g) || []).reduce((n, s) => Math.max(n, s.length + 1), 3);
  return '`'.repeat(ticks);
};

export function noteText({ from, to, moved, pr, screen, task, resumed, at }) {
  const L = [];
  L.push(`# Handoff: ${from.repo} ${from.branch}`, '');
  L.push(`Handed off from **${from.machine}** to **${to.machine}** at ${at}.`, '');
  L.push(`- From: \`${from.dir}\` on ${from.machine}`);
  L.push(`- Here: \`${to.dir}\``);
  L.push(`- Branch: \`${from.branch}\` at \`${String(from.head).slice(0, 12)}\`${from.upstream ? ` (${from.upstream}: ${from.ahead} ahead, ${from.behind} behind)` : ' (no upstream)'}`);
  if (pr) L.push(`- Pull request: #${pr.number} ${pr.title} (${pr.state}) ${pr.url}`);
  L.push(`- Conversation: ${resumed ? 'resumed: the earlier turns above this message are the same conversation.' : 'not moved: this note is all the context.'}`);
  L.push('');
  L.push('## What moved', '');
  const list = (title, xs) => { L.push(`${title}: ${xs.length ? '' : 'none'}`); for (const x of xs.slice(0, 100)) L.push(`- \`${x}\``); if (xs.length > 100) L.push(`- … ${xs.length - 100} more`); L.push(''); };
  list('Commits not on upstream', moved.commits);
  list('Staged', moved.staged);
  list('Unstaged', moved.unstaged);
  list('Untracked', moved.untracked);
  L.push('Ignored files (`.env`, keys, build output) did **not** move. Ask before recreating secrets.', '');
  L.push('Nothing was pushed. The source checkout still has the same work; its agent may still be running there.', '');
  if (task) L.push('## Task', '', task.trim(), '');
  if (screen && screen.trim()) {
    const f = fence(screen);
    L.push(`## The source agent's last screen (${from.terminal})`, '', f, screen.replace(/\s+$/, ''), f, '');
  }
  L.push('## Next', '');
  L.push('Check `git status` and `git log` here, then carry on with the work above. This file is git-ignored (`.git/info/exclude`); never commit it.');
  return L.join('\n') + '\n';
}
