// What `send` would do, from the facts alone. Pure: no I/O, so it is tested
// directly and `plan` can print it without touching either machine.
import { shq } from './names.js';

const where = (m) => m || 'here';

export function buildPlan(src, tgt, opts) {
  const refuse = [], warn = [], steps = [], writes = [];
  const to = where(tgt.machine);
  const g = (dir, cmd) => `git -C ${shq(dir)} ${cmd}`;

  // Refusals: things that would lose work or step on someone else's checkout.
  if ((src.machine || null) === (tgt.machine || null)) refuse.push(`source and target are both ${to}`);
  if (!src.branch) refuse.push('the source is on a detached HEAD: check out a branch first');
  if (!src.head) refuse.push('the source branch has no commits yet');
  if (src.changes.unmerged.length) refuse.push(`unmerged paths (finish the merge first): ${src.changes.unmerged.join(', ')}`);
  if (src.busy.length) refuse.push(`a git operation is in progress in the source (${src.busy.join(', ')})`);
  if (tgt.branchCheckedOut && tgt.branchCheckedOut !== tgt.worktree) refuse.push(`${src.branch} is already checked out on ${to} at ${tgt.branchCheckedOut}`);
  if (tgt.worktreeState === 'taken') refuse.push(`${tgt.worktree} already exists on ${to} and is not a worktree of ${src.repo}`);
  if (tgt.worktreeState === 'other') refuse.push(`${tgt.worktree} on ${to} is a worktree on another branch`);
  if (tgt.branchSha && tgt.branchSha !== src.head && tgt.branchIsAncestor === false)
    refuse.push(`${src.branch} on ${to} has commits the source does not have (${tgt.branchSha.slice(0, 8)}): merge or rename one side first`);
  if (tgt.worktreeState === 'ours' && tgt.worktreeStatus && !tgt.worktreeStatus.clean && tgt.worktreeMatches === false)
    refuse.push(`${tgt.worktree} on ${to} already has other uncommitted changes`);
  if (!tgt.base && tgt.newBaseTaken) refuse.push(`${tgt.newBase} exists on ${to} but is not a clone of ${src.repo} (pass --base)`);
  if (opts.agent === 'codex' && opts.resume) refuse.push('codex conversations cannot be moved yet: drop --resume');

  if (src.submodules) warn.push('the repo has submodules: their checkouts do not move');
  if (opts.resume && !opts.session) warn.push(`no ${opts.agent} conversation found for this checkout: only the note moves`);
  if (opts.agent === 'omp' && opts.resume) warn.push("omp resumes with the session's model: it must be set up on the target, or pick one with /model");
  if (tgt.agentLogin === false) warn.push(`${opts.agent} is not logged in on ${to}: the new agent will stop at its login screen (run \`${opts.agent} /login\` there once)`);
  if (opts.agents?.length > 1 && !opts.terminal) warn.push(`${opts.agents.length} agents work in this checkout (${opts.agents.join(', ')}): pass --terminal to pick one`);
  if (src.ignored.length) warn.push(`ignored files stay here: ${src.ignored.slice(0, 8).join(', ')}${src.ignored.length > 8 ? ', …' : ''}`);

  // 2. Base clone on the target.
  let base = tgt.base;
  if (base) {
    steps.push({ id: 'base', title: `Use the clone at ${base} on ${to} (${tgt.baseFrom})`, cmds: [] });
  } else if (tgt.canClone) {
    base = tgt.newBase;
    steps.push({ id: 'base', title: `Clone ${src.origin} into ${base} on ${to}`, cmds: [`git clone ${shq(src.origin)} ${shq(base)}`] });
    writes.push(`${to}: ${base} (new clone)`);
  } else {
    base = tgt.newBase;
    steps.push({ id: 'base', title: `Make a new repo at ${base} on ${to} from a full bundle${src.origin ? ` (${to} cannot read ${src.origin})` : ''}`,
      cmds: [`git init ${shq(base)}`, ...(src.origin ? [g(base, `remote add origin ${shq(src.origin)}`)] : [])] });
    writes.push(`${to}: ${base} (new repo)`);
  }

  // 3. Commits and uncommitted work, in one bundle.
  const prereq = tgt.base ? tgt.prereq : null;
  const counts = `${src.changes.staged.length} staged, ${src.changes.unstaged.length} unstaged, ${src.changes.untracked.length} untracked`;
  steps.push({ id: 'bundle', title: `Bundle ${src.branch}${prereq ? ` since ${prereq.slice(0, 8)}` : ' (full history)'} and the uncommitted work (${counts})`,
    cmds: [
      'git write-tree   # the index',
      'GIT_INDEX_FILE=<copy> git add -A && git write-tree   # the working tree, ignored files left out',
      'git commit-tree … ; git update-ref refs/handoff/<run>/wip …',
      `git bundle create <file> refs/heads/${src.branch} refs/handoff/<run>/wip${prereq ? ` ^${prereq.slice(0, 12)}` : ''}`,
    ] });
  writes.push(`${where(src.machine)}: refs/handoff/<run>/wip and a bundle file in ${src.common} (both removed after)`);
  steps.push({ id: 'fetch', title: `Send the bundle to ${to} in 7 MiB chunks (sha256 checked) and fetch it`,
    cmds: [g(base, `fetch <bundle> refs/heads/${src.branch}:refs/handoff/${src.branch} refs/handoff/<run>/wip:refs/handoff/<run>/wip`),
      tgt.branchSha ? (tgt.branchSha === src.head ? `# ${src.branch} is already at ${src.head.slice(0, 8)}` : g(base, `branch -f ${src.branch} refs/handoff/${src.branch}   # fast-forward`))
        : g(base, `branch ${src.branch} refs/handoff/${src.branch}`)] });
  writes.push(`${to}: refs/handoff/${src.branch} and branch ${src.branch} in ${base}`);

  // 4. Worktree.
  if (tgt.worktreeState === 'ours') steps.push({ id: 'worktree', title: `Reuse the worktree at ${tgt.worktree}`, cmds: [] });
  else {
    steps.push({ id: 'worktree', title: `Add a worktree at ${tgt.worktree}`, cmds: [g(base, `worktree add ${shq(tgt.worktree)} ${src.branch}`)] });
    writes.push(`${to}: ${tgt.worktree}`);
  }

  // 5. Uncommitted state.
  if (!src.changes.clean) steps.push({ id: 'state', title: 'Put back the index and the working tree, then compare trees with the source',
    cmds: ['git read-tree --reset -u <wip worktree>', 'git read-tree <wip index>', 'git write-tree (index) and a temp-index write-tree (working tree) = the source\'s'] });

  // 6. Conversation.
  if (opts.resume && opts.session) {
    steps.push({ id: 'session', title: `Copy the ${opts.session.kind} conversation ${opts.session.id}`, cmds: [`${opts.session.file} → ${opts.sessionTarget}`] });
    writes.push(`${to}: ${opts.sessionTarget}`);
  }

  // 7. Note.
  steps.push({ id: 'note', title: 'Write .herdr-handoff/NOTE.md (git-ignored through info/exclude)', cmds: [] });
  writes.push(`${to}: ${tgt.worktree}/.herdr-handoff/NOTE.md and a line in info/exclude`);

  // 8. Space.
  const launch = opts.launch || { argv: null, task: null };
  const spaceCmd = ['herdr-app do space.new', `--machine ${shq(tgt.machine || '')}`, `--folder ${shq(tgt.worktree)}`, '--tab handoff',
    ...(opts.name ? [`--name ${shq(opts.name)}`] : []),
    ...(launch.argv ? [`--argv ${shq(JSON.stringify(launch.argv))}`, `--task ${shq(launch.task)}`] : [])].join(' ');
  steps.push({ id: 'space', title: `Open a space on ${to}${launch.argv ? ` running ${launch.argv.join(' ')}` : ''}`, cmds: [spaceCmd] });
  writes.push(`${to}: a new Herdr space`);

  // 9. Old space.
  if (opts.stopLocal && opts.terminal) steps.push({ id: 'stop', title: `Stop the source agent ${opts.terminal} first`, cmds: [`hc interrupt ${opts.terminal}`] });
  if (!opts.keepLocal && opts.tab) steps.push({ id: 'mark', title: `Rename the source tab to "→ ${to}"`, cmds: [`herdr-app do tab.rename --id ${opts.tab} --name ${shq(`→ ${to}`)}`] });

  steps.push({ id: 'log', title: 'Log the handoff to ~/.config/herdr-handoff/log.jsonl', cmds: [] });

  return {
    ok: refuse.length === 0, refuse, warn, steps, writes,
    source: {
      machine: where(src.machine), dir: src.top, repo: src.repo, branch: src.branch, head: src.head,
      upstream: src.upstream, ahead: src.ahead, behind: src.behind, origin: src.origin, commits: src.commits,
      staged: src.changes.staged, unstaged: src.changes.unstaged, untracked: src.changes.untracked, ignored: src.ignored,
      agent: opts.terminal || null, session: opts.session ? { kind: opts.session.kind, id: opts.session.id } : null,
    },
    target: { machine: to, base, worktree: tgt.worktree, prereq, agent: opts.agent, resume: !!(opts.resume && opts.session) },
  };
}

// The plan as text for a person.
export function formatPlan(p) {
  const L = [];
  const s = p.source, t = p.target;
  L.push(`Hand off ${s.repo} ${s.branch} from ${s.machine} to ${t.machine}`);
  L.push('');
  L.push(`  source   ${s.dir}`);
  L.push(`  HEAD     ${s.head?.slice(0, 12) ?? '-'}${s.upstream ? `  (${s.upstream}: ${s.ahead} ahead, ${s.behind} behind)` : '  (no upstream)'}`);
  if (s.origin) L.push(`  origin   ${s.origin}`);
  if (s.agent) L.push(`  agent    ${s.agent}${s.session ? `  (${s.session.kind} ${s.session.id})` : ''}`);
  L.push(`  target   ${t.worktree}  (base ${t.base})`);
  L.push(`  agent    ${t.agent}${t.resume ? ', conversation resumed' : ', note only'}`);
  const list = (title, xs) => { if (xs.length) { L.push('', `${title} (${xs.length}):`); for (const x of xs.slice(0, 50)) L.push(`  ${x}`); if (xs.length > 50) L.push(`  … ${xs.length - 50} more`); } };
  list('Commits not on upstream', s.commits);
  list('Staged', s.staged);
  list('Unstaged', s.unstaged);
  list('Untracked (moves)', s.untracked);
  list('Ignored (stays)', s.ignored);
  L.push('', 'Steps:');
  p.steps.forEach((st, i) => { L.push(`  ${i + 1}. ${st.title}`); for (const c of st.cmds) L.push(`       ${c}`); });
  L.push('', 'Writes:');
  for (const w of p.writes) L.push(`  ${w}`);
  if (p.warn.length) { L.push('', 'Warnings:'); for (const w of p.warn) L.push(`  ! ${w}`); }
  if (p.refuse.length) { L.push('', 'Refused:'); for (const r of p.refuse) L.push(`  ✗ ${r}`); }
  L.push('', p.ok ? 'Nothing was changed. Run `send` with the same options to do it.' : 'Nothing was changed. Fix the refusals above first.');
  return L.join('\n');
}
