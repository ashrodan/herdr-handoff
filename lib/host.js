// Run a program here or on a Herdr machine, the same way.
//
// A host is { machine: null } (this computer) or { machine: 'dai' }. Remote
// commands go through `hc exec --on <machine>`, which takes at most 8 MB of
// stdin and keeps at most 8 MB of stdout per call (SPEC.md, spike 3): use
// transfer.js for files, never one big pipe.
import { spawn } from 'node:child_process';
import os from 'node:os';

export const HC_LIMIT = 8 * 1024 * 1024;

export class HostError extends Error {
  constructor(message, result) { super(message); this.result = result; }
}

export function hostName(host) { return host.machine || 'here'; }

// The process runner. Tests replace it with a fake (setSpawner).
let spawner = (cmd, args, opts) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ? { ...process.env, ...opts.env } : process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [], err = [];
  child.stdout.on('data', (b) => out.push(b));
  child.stderr.on('data', (b) => err.push(b));
  child.on('error', reject);
  child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 128 : 1), stdout: Buffer.concat(out), stderr: Buffer.concat(err) }));
  child.stdin.on('error', () => {}); // the program may exit before reading
  if (opts.input != null) child.stdin.end(opts.input); else child.stdin.end();
});
export function setSpawner(fn) { const old = spawner; spawner = fn; return old; }

// Run argv on host. Returns { code, stdout: Buffer, stderr: Buffer, text, err }.
// opts: cwd, input (Buffer|string), timeout (s, remote only), env, check (throw on non-zero).
export async function run(host, argv, opts = {}) {
  let cmd, args;
  const input = opts.input == null ? null : Buffer.isBuffer(opts.input) ? opts.input : Buffer.from(String(opts.input));
  if (!host.machine) {
    [cmd, ...args] = argv;
  } else {
    if (input && input.length > HC_LIMIT) throw new HostError(`input of ${input.length} bytes is over hc's 8 MB limit; use transfer.putFile`);
    cmd = 'hc';
    args = ['exec', '--on', host.machine, '--timeout', String(opts.timeout ?? 120)];
    if (opts.cwd) args.push('--cwd', opts.cwd);
    if (input) args.push('-i');
    for (const [k, v] of Object.entries(opts.env ?? {})) args.push('--env', `${k}=${v}`);
    args.push('--', ...argv);
  }
  const r = await spawner(cmd, args, { cwd: host.machine ? undefined : opts.cwd, env: host.machine ? undefined : opts.env, input });
  r.text = r.stdout.toString('utf8');
  r.err = r.stderr.toString('utf8');
  // hc reports its own failures (unknown machine, missing folder) as JSON on stdout.
  if (host.machine && r.code !== 0 && /^\{"error":/.test(r.text)) {
    try { r.hcError = JSON.parse(r.text).error; } catch {}
  }
  if (opts.check && r.code !== 0) {
    const why = r.hcError?.message || r.err.trim() || r.text.trim() || `exit ${r.code}`;
    const what = argv.slice(0, 3).join(' ').split('\n')[0].slice(0, 60);
    throw new HostError(`${hostName(host)}: ${what}… failed: ${why}`, r);
  }
  return r;
}

// Run an sh script on host with positional arguments ($1, $2, …).
export const sh = (host, script, args = [], opts = {}) => run(host, ['sh', '-c', script, 'sh', ...args], opts);

// The text a command printed, trimmed; throws when it fails.
export async function out(host, argv, opts = {}) {
  return (await run(host, argv, { ...opts, check: true })).text.trim();
}

const homes = new Map();
export async function homeOf(host) {
  if (!host.machine) return os.homedir();
  if (!homes.has(host.machine)) homes.set(host.machine, await out(host, ['sh', '-c', 'printf %s "$HOME"']));
  return homes.get(host.machine);
}
