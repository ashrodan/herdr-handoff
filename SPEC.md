# herdr-handoff: move a space or worktree to another Herdr machine

Status: design, nothing built yet. Written 2026-11-04 from Herdr's
`~/.config/herdr-app/AGENTS.md`, `herdr.d.ts`, the shipped `worktree` mod,
`hc --help`, and live probes of the two machines named below.

## Goal

From the Herdr Mac app, hand the work in one space (a repo or a git worktree,
with uncommitted changes and, if possible, the agent's conversation) to a
remote Herdr machine, and continue it there in a new space. Also the reverse
(remote → here) and remote → remote.

One action: **Space menu → Hand off to… → `dai`**. The result: a new space on
`dai`, same branch, same changes, an agent started with a handoff note (or the
same conversation resumed), and the old space marked as handed off.

## What Herdr already gives us (verified)

| Need | Mechanism | Verified |
| --- | --- | --- |
| List machines | `hc machine ls --json` (name, state, temporary); mod: `machines()` | yes: `ar-general-dev`, `dai`, both `connected`, hc 0.1.16 |
| Run a command there | `hc exec --on <m> [--cwd] [-i] <argv>`; mod: `exec(cmd, args, {cwd, on})` (no stdin) | yes |
| Send bytes there | `hc exec --on <m> -i sh -c 'cat > f'` piped; or `hc file write --on <m> <path>` piped | yes: a 435 KB git bundle arrived byte-exact both ways |
| Get bytes back | `hc exec --on <m> sh -c '… git bundle create - …' > f` | yes: `git bundle list-heads` reads it |
| Space on that machine | `herdr-app do space.new --machine <m> --folder <dir> --tab <name> --argv '["claude"]' --task "<text>"`; mod: `run("space.new", {...})` | documented; used by the `worktree` mod |
| Worktree folder convention | `~/.herdr/worktrees/<repo>/<branch, / → ->` on the space's machine | yes: both remotes use it |
| Read a file there | mod: `readTextFile(path, {on})` | documented |
| Agent tools there | `git`, `gh`, `claude`, `omp`, `codex`, `node` on both remotes (`bun` on `dai` only) | yes |
| Agent's screen | `hc read <t>` / mod `hc(["read", t])` | yes |

Limits found:

- A mod's `exec` has no stdin, and mods share one JS thread (50 ms render
  budget). So all byte moving happens in a **CLI**; the mod only starts it and
  shows its result.
- `writeTextFile` and `watchFolder` work here only. Poll remote state.
- `hc exec` stops a command after 60 s by default (`--timeout` up to 600).
  Large bundles must stream, not wait on one call; or fall back to `git push`.
- A remote space's layout is that machine's `herdr-app` doc. Structural
  commands fail while that machine is unavailable: check `machines()` layout
  is `ready` first.

## Design

Two parts in one repo, like Ship it (`mods/<name>/`, `scripts/install.sh`):

1. `bin/herdr-handoff` — a zero-dependency Node CLI. Does the work. Agents
   and scripts can call it directly.
2. `mods/handoff/` — a Herdr mod: a dialog (pick machine, options, preview of
   what will move), a progress view, commands. Calls the CLI with `exec`.

### CLI

```
herdr-handoff plan  --from <dir> [--on-from <m>] --to <m> [--json]
herdr-handoff send  --from <dir> [--on-from <m>] --to <m> [--agent claude|omp|codex|none]
                    [--resume] [--note-only] [--keep-local] [--dry-run] [--json]
herdr-handoff status [--json]          # recent handoffs (~/.config/herdr-handoff/log.jsonl)
```

`plan` changes nothing. It prints what `send` would do: repo, branch,
ahead/behind, uncommitted files, untracked files, the remote base it found,
the target folder, the agent and session it found, and every command.

### `send`, step by step

1. **Read the source** (`git` with the READ flags from the herdr-mod skill:
   `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`).
   Repo root, branch, `origin` URL, HEAD, upstream, `git status --porcelain=v2 -z`.
2. **Find a base on the target.** In order:
   a. a clone there with the same `origin` URL (search `~/dev/*`,
      `~/.herdr/worktrees/<repo>/*` common dir, and a configured list);
   b. else `git clone <origin>` there into `~/dev/<repo>` (needs the
      target's own git credentials; test with `git ls-remote` first);
   c. else a full bundle of the branch (no origin access needed).
3. **Move the commits.** `git bundle create - <base>..<branch>` here, streamed
   to the target, then `git fetch <bundle> <branch>:refs/handoff/<branch>`
   there. No push to origin, so nothing outside the two machines changes.
   Option `--push`: push the branch to origin instead (only when the user asks).
4. **Make the worktree there.** `git worktree add
   ~/.herdr/worktrees/<repo>/<slug> <branch>` (same path rule as the shipped
   `worktree` mod, so its sidebar nesting works). If the branch is already
   checked out there, refuse and say where.
5. **Move uncommitted work.**
   - Tracked changes: `git diff --binary HEAD` → `git apply --index` (staged
     state kept by a second diff of the index if it differs).
   - Untracked files: `git ls-files --others --exclude-standard -z` → tar.
     Ignored files never move (`.env`, keys). The plan lists every file.
   - Verify: `git status --porcelain` there equals here (same paths, same
     blob hashes via `git hash-object`).
6. **Move the conversation** (`--resume`, best effort, see Spikes):
   - Claude Code: `~/.claude/sessions/<pid>.json` → session id →
     `~/.claude/projects/<slug(cwd)>/<id>.jsonl`. Copy to the target's
     `~/.claude/projects/<slug(new cwd)>/<id>.jsonl`, rewrite the old cwd in
     it, start `claude --resume <id>`. Slug = path with `/` and `.` as `-`
     (seen on the remotes: `-home-exedev--herdr-worktrees-…`).
   - omp/pi: `~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl`; find the
     resume flag first.
   - The session lookup code exists in herdr-monitor `lib/transcript.js`
     (pid → session file, exact). Copy it, do not import across repos.
7. **Write the handoff note** (always, also with `--resume`):
   `.herdr-handoff/NOTE.md` in the new worktree (git-ignored there by
   `.git/info/exclude`, never committed). Contents: where it came from, branch
   and HEAD, what moved, the last ~80 lines of the source agent's screen
   (`hc read`), open PR (`gh pr view --json`), and the task text.
8. **Open the space there.** `herdr-app do space.new --machine <m> --folder
   <worktree> --name "<old name> (<m>)" --tab <tab> --argv '["claude"]'
   --task "Read .herdr-handoff/NOTE.md and continue the work."`
9. **Mark the old space.** Default: `tab.rename` to `→ <m>` and leave its
   agent running. `--stop-local`: press the agent's stop key
   (`hc interrupt`) first, so two agents never edit the same branch. Never
   kill or close the old space without a confirm.
10. **Log** one line to `~/.config/herdr-handoff/log.jsonl`.

Every step is idempotent or refuses: re-running `send` after a failure picks
up from the first step whose result is missing.

### Reverse and remote → remote

The same steps with the source on a machine (`--on-from <m>`): reads use
`hc exec --on`, the bundle streams from the source machine to here, then to
the target. Remote → remote relays through this Mac (no ssh between remotes
needed).

### Mod

- Entry points: a Space menu item and a `+` menu item open a dialog
  (`openOverlay({mod: "handoff", kind: "dialog", props: {space}})`).
  Find how the shipped `menu`/`new-menu` mods take items before adding one;
  never edit shipped mods in place (`mod.clone`).
- Dialog: machine list from `machines()` (skip `temporary` and unavailable),
  agent picker from `knownAgents({on})` (installed only), toggles
  (resume conversation, stop local agent), and the `plan --json` result as a
  list of what moves. Go runs `send --json`, shows each step with `.spin()`,
  then a button to open the new space (`space.select`).
- Commands (`nextCommand()`): `handoff.open`, `handoff.send {machine}`,
  `handoff.status`. Document them in the README.
- Hidden copies do nothing (herdr-mod rule 1). One `setShared("handoff.last",
  …)` only when a handoff finishes.

## Safety

- Nothing is pushed to origin and no PR changes unless `--push` is given.
- Ignored files never move. The plan shows the full file list before Go.
- No credentials move. Each machine uses its own `gh`/git login.
- Remote writes are limited to: the new worktree, `refs/handoff/*` in the
  base clone, the copied session file, and the space. `plan` names them all.
- Production rule (user's CLAUDE.md): a handoff is not a deploy, but never
  start an agent there with a task that deploys.

## Spikes (do these first, report results in this file)

1. `claude --resume <id>` with a session file copied to a different machine
   and cwd: does it load? Does it need the cwd fields rewritten?
2. omp: the resume flag and whether a moved session file works.
3. Bundle size limit through `hc exec -i` (try 50 MB and 500 MB; time it).
4. `space.new --machine dai` from `herdr-app do`: the returned id, and the
   space's terminal address (`dai/t…`).
5. Which `menu` hook adds a Space menu item without forking the shipped mod.

## Done when

- `herdr-handoff plan` on this repo to `dai` lists the right branch,
  changes and commands, and changes nothing (check `git status` both sides).
- `send` to `dai` of a scratch repo with a commit, a staged change, an
  unstaged change and an untracked file gives a worktree there whose
  `git status` and file hashes match here.
- An ignored `.env` in that scratch repo does not arrive.
- A new space appears on `dai` with the agent reading NOTE.md.
- Re-running `send` after killing it mid-way finishes without duplicates.
- `herdr-app check mods/handoff` passes; the dialog drives the same flow.
- Reverse (`dai` → here) works on the scratch repo.
- Tests: `node --test` for slug, plan building, status parsing, note text.
- Test only with scratch repos and demo spaces; close them afterwards
  (`space.close --id <id> --confirmed true`). Never hand off a real
  space without the user's approval.
