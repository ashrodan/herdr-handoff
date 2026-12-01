// The agent working in the source checkout, and its conversation file.
//
// Claude Code: terminal pid → ~/.claude/sessions/<pid>.json → sessionId →
// ~/.claude/projects/<slug(cwd)>/<id>.jsonl (the herdr-monitor lookup: exact,
// no guessing by folder). omp: the newest file in its sessions folder.
import fs from 'node:fs';
import path from 'node:path';
import { run, sh, homeOf } from './host.js';
import { claudeSlug, ompFolder } from './names.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = { 'claude-code': 'claude', claude: 'claude', omp: 'omp', pi: 'omp', codex: 'codex' };
export const agentKind = (app) => KINDS[app] || null;
export const AGENTS = ['claude', 'omp', 'codex', 'none'];

const hc = async (args) => {
  const r = await run({ machine: null }, ['hc', ...args]);
  if (r.code !== 0) return null;
  try { return JSON.parse(r.text); } catch { return null; }
};

// hc's address for a terminal on this source: 't7' here, 'dai/t7' there.
const onSource = (address, machine) => (machine ? address.startsWith(machine + '/') : !address.includes('/'));
const within = (cwd, top) => cwd === top || (cwd || '').startsWith(top + '/');
// hc reports the folder as the shell has it (/tmp/x); git gives the real path (/private/tmp/x).
const real = (cwd, machine) => { if (machine || !cwd) return cwd; try { return fs.realpathSync(cwd); } catch { return cwd; } };

// The agent terminals working in top on the source machine (hc ls), or the given one.
export async function findAgents(src, terminal) {
  if (terminal) {
    const t = await hc(['get', terminal, '--json']);
    if (!t) throw new Error(`no terminal ${terminal}`);
    return [t];
  }
  const ls = await hc(['ls', '--json']);
  const list = (ls?.terminals ?? []).filter((t) => agentKind(t.agent) && onSource(t.address, src.machine) && within(real(t.cwd, src.machine), src.top));
  const full = [];
  for (const t of list) full.push((await hc(['get', t.address, '--json'])) || t);
  return full;
}

export function describeTerminal(t) {
  return {
    address: t.address,
    kind: agentKind(t.status?.app || t.report?.app || t.agent || t.foreground?.name),
    pid: t.foreground?.pid ?? null,
    cwd: t.foreground?.cwd || t.cwd || null,
    tab: t.labels?.['herdr.tab'] ?? null,
    space: t.labels?.['herdr.space'] ?? null,
    where: t.labels?.where || t.where || null,
  };
}

// The session file for an agent terminal on host. Returns { kind, id, file } or null.
export async function findSession(host, term, { sessionId } = {}) {
  const home = await homeOf(host);
  if (term.kind === 'claude') {
    let id = sessionId, cwd = term.cwd;
    if (!id && term.pid) {
      const r = await sh(host, 'cat "$1"', [`${home}/.claude/sessions/${term.pid}.json`]);
      try { const s = JSON.parse(r.text); id = s.sessionId; cwd = s.cwd || cwd; } catch {}
    }
    if (!id || !UUID.test(id)) return null;
    const direct = cwd && `${home}/.claude/projects/${claudeSlug(cwd)}/${id}.jsonl`;
    const r = await sh(host, 'if [ -n "$1" ] && [ -f "$1" ]; then echo "$1"; else ls "$2"/*/"$3".jsonl 2>/dev/null | head -1; fi', [direct || '', `${home}/.claude/projects`, id]);
    const file = r.text.trim();
    return file ? { kind: 'claude', id, file } : null;
  }
  if (term.kind === 'omp') {
    const dir = `${home}/.omp/agent/sessions/${ompFolder(term.cwd, home)}`;
    const pick = sessionId ? `ls "$1"/*_"$2"*.jsonl 2>/dev/null | head -1` : 'ls -t "$1"/*.jsonl 2>/dev/null | head -1';
    const file = (await sh(host, pick, [dir, sessionId || ''])).text.trim();
    if (!file) return null;
    const id = path.posix.basename(file).replace(/\.jsonl$/, '').split('_').pop();
    return { kind: 'omp', id, file };
  }
  return null;
}

// Where the session goes on the target, and its file as the target needs it.
// Claude: unchanged (spike 1). omp: the cwd in its `session` header rewritten (spike 2).
export function placeSession(session, buf, { home, worktree }) {
  const name = path.posix.basename(session.file);
  if (session.kind === 'claude') return { file: `${home}/.claude/projects/${claudeSlug(worktree)}/${name}`, buf };
  if (session.kind === 'omp') {
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < Math.min(lines.length, 20); i++) {
      if (!lines[i].startsWith('{')) continue;
      let r; try { r = JSON.parse(lines[i]); } catch { continue; }
      if (r.type === 'session') { r.cwd = worktree; lines[i] = JSON.stringify(r); break; }
    }
    return { file: `${home}/.omp/agent/sessions/${ompFolder(worktree, home)}/${name}`, buf: Buffer.from(lines.join('\n')) };
  }
  throw new Error(`cannot move a ${session.kind} session`);
}

export const TASK = 'Read .herdr-handoff/NOTE.md and continue the work.';

// The argv and first message for the new space's agent.
export function agentLaunch(agent, { resume, session, sessionFile }) {
  if (agent === 'none') return { argv: null, task: null };
  if (agent === 'claude') return { argv: resume && session ? ['claude', '--resume', session.id] : ['claude'], task: TASK };
  if (agent === 'omp') return { argv: resume && sessionFile ? ['omp', '--resume', sessionFile] : ['omp'], task: TASK };
  if (agent === 'codex') return { argv: ['codex'], task: TASK };
  throw new Error(`unknown agent ${agent} (use ${AGENTS.join(', ')})`);
}
