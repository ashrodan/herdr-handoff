# herdr-handoff

Hand a Herdr space or git worktree to another Herdr machine: the branch, the
uncommitted changes and the agent's context move, and a new space opens there.

Status: the CLI (`plan`, `send`, `status`) works. The Herdr mod (dialog) is
not built yet. See [SPEC.md](SPEC.md), including the spike results.

## Use

Node 20+, no dependencies. Needs `hc` and `herdr-app` on this computer.

```sh
# What would move, and every command and write. Changes nothing.
bin/herdr-handoff plan --from ~/dev/app --to dai

# Do it. A re-run after a failure finishes the job without duplicates.
bin/herdr-handoff send --from ~/dev/app --to dai [--resume] [--agent claude|omp|codex|none]

# Back from a machine to this computer.
bin/herdr-handoff send --from /home/me/.herdr/worktrees/app/feat-x --on-from dai --to here

bin/herdr-handoff status          # recent handoffs
```

`plan` and `send` take `--json`. `send` exits 3 when the plan refuses (for
example, the branch is checked out on the target already).

What happens:

1. Find a clone of the repo on the target (same `origin`, in `~/*`, `~/dev/*`
   or `~/.herdr/worktrees/<repo>/*`), else clone it, else start an empty repo.
2. Snapshot the index and the working tree as two commits (a copy of the
   index is used: the source is not changed), bundle them with the branch,
   and send the bundle in 7 MiB chunks through `hc exec` (sha256 checked).
3. Add a worktree at `~/.herdr/worktrees/<repo>/<branch>`, put back the
   staged and unstaged state, and check that both trees equal the source's.
4. With `--resume`, copy the Claude Code (or omp) conversation.
5. Write `.herdr-handoff/NOTE.md` (git-ignored) and open a space there with
   the agent told to read it. Rename the source tab to `→ <machine>`.

Nothing is pushed to origin. Ignored files (`.env`, `node_modules/`) never
move.

## Test

```sh
npm test
```
