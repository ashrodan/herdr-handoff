// herdr-handoff: plan | send | status
import { run } from './host.js';
import { readSource, readTarget, agentLogin, isAncestor } from './facts.js';
import { findAgents, describeTerminal, findSession, placeSession, agentLaunch, AGENTS } from './agent.js';
import { buildPlan, formatPlan } from './plan.js';
import { readLog, formatLog } from './log.js';
import fs from 'node:fs';
import path from 'node:path';

export const USAGE = `herdr-handoff: move a git checkout, its uncommitted work and its agent to another Herdr machine

  herdr-handoff plan   --from <dir> [--on-from <m>] --to <m|here> [options] [--json]
  herdr-handoff send   --from <dir> [--on-from <m>] --to <m|here> [options] [--json]
  herdr-handoff status [--json] [-n <count>]

Options for plan and send:
  --agent claude|omp|codex|none   agent for the new space (default: the source agent's kind, else claude)
  --resume                        move the agent's conversation too (claude, omp)
  --note-only                     do not move the conversation (the default)
  --terminal <addr>               the source agent terminal (default: the one agent working in --from)
  --session <id>                  the conversation to move (default: the terminal's)
  --base <dir>                    the clone to use on the target (default: found by origin URL)
  --name <text>                   name for the new space (default: unnamed, so it nests under its repo)
  --task <text>                   a task line for NOTE.md
  --stop-local                    interrupt the source agent before copying its conversation
  --keep-local                    leave the source tab's name alone
  --dry-run                       send: print the plan and stop
  --events <file>                 send: also append each step event (JSON lines) to file

Nothing is pushed to origin. Ignored files never move.`;

const FLAGS = new Set(['resume', 'note-only', 'stop-local', 'keep-local', 'dry-run', 'json', 'help', 'push']);
const VALUES = new Set(['from', 'on-from', 'to', 'agent', 'terminal', 'session', 'base', 'name', 'task', 'n', 'events']);

export function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { o.help = true; continue; }
    if (a === '-n') { o.n = argv[++i]; continue; }
    if (!a.startsWith('--')) { o._.push(a); continue; }
    let [k, v] = a.slice(2).split(/=(.*)/s, 2);
    if (FLAGS.has(k)) { o[camel(k)] = true; continue; }
    if (!VALUES.has(k)) throw new Error(`unknown option --${k}`);
    if (v === undefined) { v = argv[++i]; if (v === undefined) throw new Error(`--${k} needs a value`); }
    o[camel(k)] = v;
  }
  if (o.noteOnly) o.resume = false;
  return o;
}
const camel = (k) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());

export const targetMachine = (to) => (to === 'here' || to === 'local' || to === '' ? null : to);

async function checkMachine(name) {
  if (!name) return;
  const r = await run({ machine: null }, ['hc', 'machine', 'ls', '--json'], { check: true });
  const m = JSON.parse(r.text).machines.find((x) => x.name === name);
  if (!m) throw new Error(`unknown machine ${name} (hc machine ls)`);
  if (m.state !== 'connected') throw new Error(`machine ${name} is ${m.state}`);
}

// Read both sides and build the plan. Changes nothing.
export async function prepare(o, log = () => {}) {
  if (!o.from) throw new Error('--from <dir> is required');
  if (o.to === undefined) throw new Error('--to <machine|here> is required');
  if (o.agent && !AGENTS.includes(o.agent)) throw new Error(`--agent must be one of ${AGENTS.join(', ')}`);
  if (o.push) throw new Error('--push is not built: nothing is pushed by herdr-handoff');
  const srcHost = { machine: o.onFrom || null };
  const tgtHost = { machine: targetMachine(o.to) };
  await checkMachine(srcHost.machine);
  await checkMachine(tgtHost.machine);

  log(`reading ${o.from} on ${srcHost.machine || 'here'}`);
  const src = await readSource(srcHost, o.from);

  const terms = (await findAgents(src, o.terminal)).map(describeTerminal);
  const term = terms.length === 1 ? terms[0] : null;
  const agent = o.agent || term?.kind || 'claude';
  let session = null;
  if (o.resume && term && term.kind === agent) session = await findSession(srcHost, term, { sessionId: o.session });

  log(`reading ${tgtHost.machine || 'here'}`);
  const tgt = await readTarget(tgtHost, src, { base: o.base });
  if (tgt.branchSha && tgt.branchSha !== src.head) tgt.branchIsAncestor = await isAncestor(srcHost, src.top, tgt.branchSha, src.head);
  tgt.agentLogin = await agentLogin(tgtHost, agent);

  const sessionTarget = session ? placeSession(session, Buffer.alloc(0), { home: tgt.home, worktree: tgt.worktree }).file : null;
  const launch = agentLaunch(agent, { resume: o.resume, session, sessionFile: sessionTarget });
  const plan = buildPlan(src, tgt, {
    agent, resume: !!o.resume, session, sessionTarget, launch, name: o.name,
    terminal: term?.address || null, tab: term?.tab ? (srcHost.machine ? `${srcHost.machine}/${term.tab}` : term.tab) : null,
    agents: terms.map((t) => t.address), stopLocal: !!o.stopLocal, keepLocal: !!o.keepLocal,
  });
  return { o, srcHost, tgtHost, src, tgt, term, agent, session, sessionTarget, launch, plan };
}

// Each send event as a JSON line in file, for a watcher such as the Herdr mod.
export function eventWriter(file) {
  if (!file) return () => {};
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  // Event files are for a watcher of one run: drop ones older than a day.
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    try { const st = fs.statSync(path.join(dir, f)); if (Date.now() - st.mtimeMs > 86_400_000) fs.rmSync(path.join(dir, f)); } catch {}
  }
  fs.writeFileSync(file, '');
  return (ev) => fs.appendFileSync(file, JSON.stringify({ ...ev, at: Date.now() }) + '\n');
}

export async function main(argv, io = { out: (s) => process.stdout.write(s + '\n'), err: (s) => process.stderr.write(s + '\n') }) {
  let o;
  try { o = parseArgs(argv); } catch (e) { io.err(`${e.message}\n\n${USAGE}`); return 2; }
  const cmd = o._[0];
  if (o.help || !cmd) { io.out(USAGE); return cmd || o.help ? 0 : 2; }
  const progress = o.json ? () => {} : (s) => io.err(`· ${s}`);
  try {
    if (cmd === 'plan') {
      const p = await prepare(o, progress);
      io.out(o.json ? JSON.stringify(p.plan, null, 2) : formatPlan(p.plan));
      return p.plan.ok ? 0 : 3;
    }
    if (cmd === 'send') {
      const p = await prepare(o, progress);
      if (o.dryRun || !p.plan.ok) {
        io.out(o.json ? JSON.stringify(p.plan, null, 2) : formatPlan(p.plan));
        return p.plan.ok ? 0 : 3;
      }
      const { send } = await import('./send.js');
      const show = o.json ? (ev) => io.out(JSON.stringify(ev)) : (ev) => io.err(ev.done ? `✓ ${ev.title}${ev.detail ? `: ${ev.detail}` : ''}` : `… ${ev.title}`);
      const record = eventWriter(o.events);
      let result;
      try {
        result = await send(p, (ev) => { record(ev); show(ev); });
      } catch (e) { record({ error: e.message }); throw e; }
      record({ result });
      if (!o.json) io.out(`\nHanded off to ${result.target.machine}: ${result.target.worktree}${result.space ? `\nspace ${result.space.space}, agent terminal ${result.space.terminal}` : ''}`);
      else io.out(JSON.stringify({ result }));
      return 0;
    }
    if (cmd === 'status') {
      const entries = await readLog(Number(o.n) || 20);
      io.out(o.json ? JSON.stringify(entries, null, 2) : formatLog(entries));
      return 0;
    }
    io.err(`unknown command ${cmd}\n\n${USAGE}`);
    return 2;
  } catch (e) {
    if (o.json) io.out(JSON.stringify({ error: e.message }));
    else io.err(`herdr-handoff: ${e.message}`);
    return 1;
  }
}
