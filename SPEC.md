# herdr-handoff: move a space or worktree to another Herdr machine

Status: spikes done (see Spike results). CLI `plan`/`send`/`status` built and
tested (see Done when). Mod (dialog) built and tested. Written 2026-11-04 from Herdr's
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
- `hc exec -i` / `hc file write` take at most 8 MB of stdin, and `hc exec`
  keeps at most 8 MB of stdout (spike 3). Every transfer is chunked.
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
   a. a clone there with the same `origin` URL (search `~/*`, `~/dev/*`,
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
     `~/.claude/projects/<slug(cwd)>/<id>.jsonl`. Copy it unchanged to the
     target's `~/.claude/projects/<slug(new cwd)>/<id>.jsonl` and start
     `claude --resume <id>`. No `cwd` rewrite (spike 1). Slug = every
     non-alphanumeric character as `-`.
   - omp: `~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl`. Copy it,
     rewrite the `cwd` in its `session` header line, start
     `omp --resume <path>`. Opt-in only: the model must be set up on the
     target (spike 2).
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

### Spike results (2026-11-04)

Run from this Mac (hc 0.1.17, Claude Code 2.1.318, omp 18.15.0) against
`ar-general-dev` and `dai` (both hc 0.1.16). Every scratch folder, session
file and demo space was removed afterwards.

**Machine facts found on the way**

- `dai` has Claude Code 2.1.228 but is **not logged in**
  (`claude auth status`: `loggedIn: false`; `claude -p` fails with "OAuth
  session expired"). An agent started there stops at the login screen. Fix:
  run `claude /login` on `dai` once. `ar-general-dev` is logged in (2.1.311).
- On both remotes repos live in `~/<repo>` (`~/dash-ai-agent`), not
  `~/dev/<repo>` (no `~/dev` on `dai`). The base search must look in `~/*`
  as well as `~/dev/*`.
- `hc exec --on` runs a non-login shell. Agents' PATH and keys are in the
  login shell, so agent commands run through `bash -lc`.

**1. Claude Code resume on another machine and folder: works, no rewrite.**
A session made here in `/private/tmp/hh-spike/s1` (475 KB, 23 `cwd` fields)
was copied unchanged to `ar-general-dev` at
`~/.claude/projects/-home-exedev-hh-spike-s1/<id>.jsonl`. Then
`claude --resume <id> -p …` in `~/hh-spike-s1` answered with the code word
from the first turn. An older Claude (2.1.311) read a file written by a newer
one (2.1.318).
- The `cwd` fields need **no** rewrite. Old turns keep the old path; new turns
  are appended to the same file with the new `cwd`.
- Claude finds the session by id in **any** project folder: a resume from a
  second folder (`~/hh-spike-s2`) also worked and appended to the file in
  `-home-exedev-hh-spike-s1`. We still copy it to `slug(new cwd)`, so that
  herdr-monitor's exact lookup and `claude --continue` find it.
- Slug rule (from herdr-monitor `projectSlug`, confirmed): every
  non-alphanumeric character becomes `-`.
- In a Herdr space (spike 4), `argv: ["claude","--resume",<id>]` showed the
  old conversation, and `--task` arrived as the next message of that
  conversation.

**2. omp: `--resume <path>` loads a moved file; the model is the problem.**
- Flags: `-r, --resume=<id prefix | path>`, `-c, --continue`,
  `--session-dir`, `--model`. Sessions are
  `~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl`. The folder is
  `-<path under home, / → ->` for folders under home
  (`-.herdr-worktrees-dash-ai-agent-x`), else `--<abs path, / → ->--`
  (`--private-tmp-hh-spike-o1--`).
- Session format v3 keeps `cwd` only in the `session` header line.
  Resume **by id** refuses when that folder is missing on the target
  ("belongs to a directory that no longer exists … run interactively to move
  it"). Resume **by path**, or by id after rewriting the header `cwd`, loads it.
- Then omp restores the session's model. `xai-oauth/grok-4.7` from here was
  not set up on `ar-general-dev` ("Could not restore model"). `--model haiku`
  failed (no Anthropic key there); `--model gpt-5.6-sol` failed (Codex with a
  ChatGPT account does not allow it). So the remote omp logins decide it, not
  the file.
- Decision: omp resume is opt-in and best effort. `send` rewrites the header
  `cwd`, starts `omp --resume <path>` (interactive, so the person can pick a
  model with `/model`), and the NOTE.md is always written as the fallback.
  The default for omp is note-only.

**3. Byte transfer: 8 MB per call, both ways. Chunk it.**
- `hc exec -i` and `hc file write` refuse more than 8 MB of stdin
  (`invalid_params: at most 8 MB piped in`). `hc exec` stdout is cut at 8 MB
  (`[hc] output cut: kept the first 8 MB`), stderr at 1 MB.
- Chunked (7 MiB per call, `cat >> f.part`, then `sha256sum`, then `mv`),
  random data, to `dai`: **50 MB in 3.9 s, 500 MB in 33.6 s** (about
  15 MB/s), sha256 equal. Chunked pull back (`dd skip=i` per call): 50 MB in
  4.5 s, byte-exact.
- Each chunk call is far below the 60 s `--timeout`, so no call needs a
  longer one.
- `ssh dai` / `ssh ar-general-dev` also work from this Mac (BatchMode), but
  the CLI uses only `hc` so it needs no ssh config and works for remote →
  remote through this Mac.
- Design change: every transfer goes through one `putFile` / `getFile`
  helper that chunks at 7 MiB and checks sha256. Git bundles are usually
  small, but the 8 MB limit makes chunking required, not an optimisation.

**4. `space.new --machine`: ids are machine-prefixed.**
`herdr-app do space.new --machine ar-general-dev --folder … --name … --tab …
--argv '[…]' [--task …]` printed
`{"space":"ar-general-dev/sp1422…","tab":"ar-general-dev/tb2793…","terminal":"ar-general-dev/t1"}`.
- The terminal address is `<machine>/t<n>`; `hc read`, `hc get`, `hc wait`
  take it as is. The terminal's labels hold the local ids (no prefix).
- The agent runs inside the login shell wrapper; `hc get` shows
  `foreground.argv` = the agent's argv and `report.app` = `claude-code`.
- `space.close --id <machine>/sp… --confirmed true` closes it. Closed spaces
  stay in `herdr-app ls` → `recent` (by design).

**5. Space menu item: no hook.** The `spaces` mod opens
`openOverlay({mod: "menu", props: {tab: "space", target: {id}}})`, and
`menu/main.js` has a fixed item list per `tab` (Rename, New/Open/Remove
worktree, Close). The only layout setting is `terminal_menu`, which replaces
the whole terminal right-click menu, not the space menu. A real Space menu
item needs clones of both `spaces` and `menu` plus a cloned layout. The `+`
menu (`new-menu`) lists `knownAgents()` only.
- Decision for the mod: entry points that need no fork:
  1. a key binding `"mod.open:handoff"` (the mod's `mod.json` overlay is the
     dialog; `mod.open` toggles it), also reachable from the palette
     (`app.palette` → `mod.open`);
  2. the dialog reads the focused space (`focused().space`) as the source.
- Added later (2026-11-04): a `handoff-button` block beside the ship-it bar,
  and terminal right-click through the layout's `terminal_menu`
  (`handoff-menu`, a copy of the shipped `menu` with "Hand off…" added; it
  passes the clicked terminal, so the CLI gets `--terminal`). The copy must
  be refreshed by hand when Herdr's `menu` changes.
- Ask Herdr for a menu extension point (for example items from
  `shared("menu.space.items")`). Until then, no Space menu item.

## Done when

Progress (2026-11-04), checked by hand with a scratch repo (commit, staged
change, staged delete, staged + unstaged on one file, unstaged change,
untracked files incl. a space in the name, symlink, executable, binary,
ignored `.env` and `node_modules/`):

- [x] `plan` on this repo to `dai`: right branch, commits, untracked files;
      `git status` here unchanged, nothing created on `dai`.
- [x] `send` to `dai`: `git status --porcelain=v2`, `git ls-files -s` and
      `git hash-object` of every file equal on both sides.
- [x] `.env` and `node_modules/` did not arrive.
- [x] A space opened on `dai` with the task typed in. Claude there stopped at
      "Login expired" (`dai` is not logged in, see spike results). On
      `ar-general-dev` the agent read NOTE.md and checked the state itself.
- [x] Killed (SIGKILL, `HERDR_HANDOFF_DIE_AFTER=worktree`) and re-run: finished,
      one space, no leftover refs or bundle files. Plain re-run: every step
      reports "already".
- [x] `herdr-app check mods/handoff` passes. In the real window, on a scratch
      repo and demo space: the dialog showed the plan (1 staged, 1 unstaged,
      1 untracked, `.env` stays), `handoff.send` ran it to `ar-general-dev`
      with live steps, and the agent there read NOTE.md and reported that
      exact state. A second send through the dialog reused the clone,
      worktree and space.
- [x] Reverse (`dai` → here, `--base`): fast-forwarded the branch, status and
      hashes equal; it refused while the branch was checked out here.
- [x] `npm test`: slug, status parsing, plan building, note text, chunked
      transfer (fake `hc`), argument parsing.
- [x] Scratch repos and demo spaces closed and removed.

- [x] `--resume` through `send`: a local Claude agent's conversation moved to
      `ar-general-dev`; the new agent read NOTE.md, then answered the code word
      given before the handoff.
- [x] A 19.5 MB bundle (20 MB untracked file) through `send`, in 3 chunks.
- [x] Remote → remote (`ar-general-dev` → `dai`, relayed here): HEAD, status
      and hashes equal on all three machines.

Found on the way: `hc ls` gives a terminal's folder as the shell has it
(`/tmp/x`) and git gives the real path (`/private/tmp/x`), so local folders
are compared by `realpath`. `hc get` names the agent in `status.app`. Claude
asks to trust a folder it has not seen; a new worktree under
`~/.herdr/worktrees` on the remotes did not ask, a new `/tmp` folder here did.

Not yet run: an omp handoff through `send` (spike 2 covers the file move).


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
