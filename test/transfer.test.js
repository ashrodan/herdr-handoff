// putFile/getFile against a fake `hc exec` that keeps files in memory and
// enforces hc's 8 MB per-call limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setSpawner, HC_LIMIT, run } from '../lib/host.js';
import { putFile, getFile, CHUNK, sha256 } from '../lib/transfer.js';

function fakeHc() {
  const files = new Map();
  const calls = [];
  const spawner = async (cmd, args, { input }) => {
    assert.equal(cmd, 'hc');
    const dash = args.indexOf('--');
    const argv = args.slice(dash + 1);
    calls.push(argv);
    if (input && input.length > HC_LIMIT) return { code: 1, stdout: Buffer.from('{"error":{"message":"at most 8 MB piped in"}}'), stderr: Buffer.alloc(0) };
    const [, , script, , ...pos] = argv; // sh -c script sh args…
    const ok = (out = '') => ({ code: 0, stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: Buffer.alloc(0) });
    if (script.startsWith('mkdir -p')) { files.set(pos[0], Buffer.alloc(0)); return ok(); }
    let m;
    if ((m = script.match(/^cat >> '(.+)'$/))) { files.set(m[1], Buffer.concat([files.get(m[1]) ?? Buffer.alloc(0), input])); return ok(); }
    if (script.includes('sha256sum')) return ok(`${sha256(files.get(pos[0]))}  ${pos[0]}\n`);
    if (script.startsWith('mv -f')) { files.set(pos[1], files.get(pos[0])); files.delete(pos[0]); return ok(); }
    if (script.startsWith('wc -c')) return ok(`${files.get(pos[0]).length}\n`);
    if ((m = script.match(/^dd if="\$1" bs=(\d+) skip=(\d+) count=1/))) {
      const bs = +m[1], i = +m[2];
      return ok(files.get(pos[0]).subarray(i * bs, (i + 1) * bs));
    }
    throw new Error(`unexpected script ${script}`);
  };
  return { files, calls, spawner };
}

test('putFile sends in chunks under the hc limit, checks sha256, renames .part', async () => {
  const fake = fakeHc();
  const old = setSpawner(fake.spawner);
  try {
    const buf = crypto.randomBytes(CHUNK * 2 + 12345);
    let progress = 0;
    await putFile({ machine: 'dai' }, '/x/f.bundle', buf, { onChunk: (n) => { progress = n; } });
    assert.ok(fake.files.get('/x/f.bundle').equals(buf));
    assert.ok(!fake.files.has('/x/f.bundle.part'));
    assert.equal(fake.calls.filter((c) => c[2].startsWith('cat >>')).length, 3);
    assert.equal(progress, buf.length);
    const back = await getFile({ machine: 'dai' }, '/x/f.bundle');
    assert.ok(back.equals(buf));
  } finally { setSpawner(old); }
});

test('putFile stops when the sha256 differs', async () => {
  const fake = fakeHc();
  const old = setSpawner(async (cmd, args, o) => {
    const r = await fake.spawner(cmd, args, o);
    if (args.at(-3)?.includes?.('sha256sum') || args.some((a) => String(a).includes('sha256sum'))) return { ...r, stdout: Buffer.from('0'.repeat(64) + '  x\n') };
    return r;
  });
  try {
    await assert.rejects(putFile({ machine: 'dai' }, '/x/g', Buffer.from('hello')), /arrived damaged/);
    assert.ok(!fake.files.has('/x/g'));
  } finally { setSpawner(old); }
});

test('run refuses stdin over 8 MB on a machine before calling hc', async () => {
  await assert.rejects(run({ machine: 'dai' }, ['cat'], { input: Buffer.alloc(HC_LIMIT + 1) }), /8 MB limit/);
});

test('run builds hc exec arguments: --on, --timeout, --cwd, -i, --env, --', async () => {
  let seen;
  const old = setSpawner(async (cmd, args) => { seen = [cmd, ...args]; return { code: 0, stdout: Buffer.from('ok'), stderr: Buffer.alloc(0) }; });
  try {
    const r = await run({ machine: 'dai' }, ['git', 'status'], { cwd: '/r', input: 'x', env: { A: '1' }, timeout: 30 });
    assert.equal(r.text, 'ok');
    assert.deepEqual(seen, ['hc', 'exec', '--on', 'dai', '--timeout', '30', '--cwd', '/r', '-i', '--env', 'A=1', '--', 'git', 'status']);
  } finally { setSpawner(old); }
});
