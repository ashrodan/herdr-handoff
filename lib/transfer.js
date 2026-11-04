// Move files between hosts in chunks small enough for hc (SPEC.md, spike 3:
// 8 MB per call each way). Every file is checked by sha256 at the end.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, sh, HostError, hostName } from './host.js';
import { shq } from './names.js';

export const CHUNK = 7 * 1024 * 1024;

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function remoteSha(host, file) {
  // sha256sum on Linux, shasum on macOS.
  const r = await sh(host, 'if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi', [file], { check: true });
  return r.text.trim().split(/\s+/)[0];
}

// Write buf to file on host (folders made). Writes file.part, then renames, so
// a killed transfer never leaves a short file under the real name.
export async function putFile(host, file, buf, { onChunk } = {}) {
  if (!host.machine) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file + '.part', buf);
    await fs.rename(file + '.part', file);
    return;
  }
  const part = file + '.part';
  await sh(host, 'mkdir -p "$(dirname "$1")" && : > "$1"', [part], { check: true });
  for (let off = 0, i = 0; off < buf.length; off += CHUNK, i++) {
    await run(host, ['sh', '-c', `cat >> ${shq(part)}`], { input: buf.subarray(off, off + CHUNK), check: true });
    onChunk?.(Math.min(off + CHUNK, buf.length), buf.length);
  }
  const want = sha256(buf);
  const got = await remoteSha(host, part);
  if (got !== want) throw new HostError(`${hostName(host)}: ${file} arrived damaged (sha256 ${got.slice(0, 12)} ≠ ${want.slice(0, 12)})`);
  await sh(host, 'mv -f "$1" "$2"', [part, file], { check: true });
}

// Read a file from host into a Buffer.
export async function getFile(host, file) {
  if (!host.machine) return fs.readFile(file);
  const size = Number((await sh(host, 'wc -c < "$1"', [file], { check: true })).text.trim());
  const bufs = [];
  for (let i = 0; i * CHUNK < size; i++) {
    const r = await sh(host, `dd if="$1" bs=${CHUNK} skip=${i} count=1 2>/dev/null`, [file], { check: true });
    bufs.push(r.stdout);
  }
  const buf = Buffer.concat(bufs);
  if (buf.length !== size) throw new HostError(`${hostName(host)}: read ${buf.length} of ${size} bytes of ${file}`);
  const want = await remoteSha(host, file);
  if (sha256(buf) !== want) throw new HostError(`${hostName(host)}: ${file} came back damaged`);
  return buf;
}

export async function exists(host, file) {
  if (!host.machine) return fs.stat(file).then(() => true, () => false);
  return (await sh(host, 'test -e "$1"', [file])).code === 0;
}

export async function remove(host, file) {
  if (!host.machine) return fs.rm(file, { force: true });
  await sh(host, 'rm -f "$1"', [file]);
}
