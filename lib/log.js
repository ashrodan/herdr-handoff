// ~/.config/herdr-handoff: log.jsonl (one line per finished handoff) and
// runs/<key>.json (what a run already did, so a re-run skips it).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const configDir = () => process.env.HERDR_HANDOFF_HOME || path.join(os.homedir(), '.config', 'herdr-handoff');

export async function appendLog(entry) {
  await fs.mkdir(configDir(), { recursive: true });
  await fs.appendFile(path.join(configDir(), 'log.jsonl'), JSON.stringify(entry) + '\n');
}

export async function readLog(n = 20) {
  const text = await fs.readFile(path.join(configDir(), 'log.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }).slice(-n).reverse();
}

export function formatLog(entries) {
  if (!entries.length) return 'No handoffs yet.';
  return entries.map((e) => `${e.at}  ${e.repo} ${e.branch}  ${e.from} → ${e.to}  ${e.worktree}${e.space ? `  (${e.space})` : ''}`).join('\n');
}

const runFile = (key) => path.join(configDir(), 'runs', `${key}.json`);
export async function readRun(key) {
  try { return JSON.parse(await fs.readFile(runFile(key), 'utf8')); } catch { return {}; }
}
export async function writeRun(key, state) {
  await fs.mkdir(path.dirname(runFile(key)), { recursive: true });
  await fs.writeFile(runFile(key), JSON.stringify(state, null, 2));
}
