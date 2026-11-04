# herdr-handoff

Hand a Herdr space or git worktree to another Herdr machine: the branch, the
uncommitted changes and the agent's context move, and a new space opens there.

Status: the CLI (`plan`, `send`, `status`) and the Herdr dialog (`mods/handoff`)
work. See [SPEC.md](SPEC.md), including the spike results.

## Try it

```sh
scripts/install.sh --key cmd-shift-y   # copy the mod into Herdr, bind a key (optional)
```

Then focus a space whose terminal is in a git checkout and press the key (or
run `herdr-app do mod.open --name handoff`, or `mod.open` from the palette).
Pick a machine: the dialog shows what moves and every step. **Hand off** runs
it and shows each step; **Open the new space** goes there.

To try it without risk, use a scratch repo:

```sh
mkdir /tmp/hh-try && cd /tmp/hh-try && git init -b try && echo a > a && git add a && git commit -m init
echo b >> a; echo new > n          # some uncommitted work
herdr-app do space.new --folder /tmp/hh-try --name hh-try
```

Afterwards, close both spaces and remove `~/hh-try` and
`~/.herdr/worktrees/hh-try` on the target.

### Dialog commands

`herdr-app do handoff.<command>` reaches an open dialog (Herdr has no click
command, so these are how a script drives it):

| Command | Does |
| --- | --- |
| `to:<machine>` / `to:here` | pick the target and read the plan |
| `agent:claude\|omp\|codex\|none` | pick the agent for the new space |
| `resume` | toggle "Move the conversation" |
| `send` | hand off (same as the button or Enter) |
| `refresh` | read the plan again |
| `close` | close the dialog |

The dialog only runs the CLI (`plan --json`, then `send --json --events
<file>`) and reads its JSON; it writes nothing itself. Herdr has no hook for a
Space menu item yet (SPEC.md, spike 5), so it opens by key or palette.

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

`plan` and `send` take `--json`; `send --events <file>` also writes each step as a JSON line (the dialog reads it). `send` exits 3 when the plan refuses (for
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
