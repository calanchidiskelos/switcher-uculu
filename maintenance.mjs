// Campionamento locale. Non entra mai nelle directory o nei profili di Chrome.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, readFile, rename, statfs, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, parse, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const week = 7 * 86400_000;
const configTemp = /^config-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/;
const own = stat => !process.getuid || stat.uid === process.getuid();
const regular = stat => stat?.isFile() && !stat.isSymbolicLink() && own(stat) && stat.nlink === 1;
const maybeStat = path => lstat(path).catch(e => {
  if (e.code !== 'ENOENT') throw e;
  return null;
});

// Controlla ogni componente prima di proseguire, anche quelli già esistenti.
async function checkDirectory(dir, create = false) {
  if (!isAbsolute(dir) || normalize(dir) !== dir) throw Error('Percorso non valido.');
  const root = parse(dir).root;
  if (dir === root) throw Error('Directory non valida.');
  let path = root;
  for (const part of dir.slice(root.length).split(sep)) {
    path = join(path, part);
    if (create && !await maybeStat(path)) await mkdir(path, { mode: 0o700 });
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('Directory non sicura.');
    if (path === dir && (!own(info) || (process.getuid && (info.mode & 0o022)))) {
      throw Error('Permessi della directory non validi.');
    }
  }
}

async function readJson(path, info, limit) {
  if (!regular(info) || info.size > limit) return null;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat();
    if (current.ino !== info.ino || current.dev !== info.dev || !regular(current) || current.size > limit) return null;
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}

// Solo file temporanei privati dell'editor rimasti dopo un salvataggio interrotto.
// In caso di dubbio si salta il file. Nessuna scansione ricorsiva.
export async function cleanEditor(dir, now) {
  await checkDirectory(dir);
  let bytes = 0;
  for await (const entry of await opendir(dir)) {
    if (!entry.isFile() || !configTemp.test(entry.name)) continue;
    try {
      const path = join(dir, entry.name);
      const info = await lstat(path);
      if (!regular(info) || (process.getuid && (info.mode & 0o077)) || !(info.mtimeMs < now - week)) continue;
      const object = await readJson(path, info, 1024 * 1024);
      if (!Array.isArray(object?.profiles) || !['watch', 'observe'].includes(object.mode) ||
          !Number.isInteger(object.intervalSeconds)) continue;
      const again = await lstat(path);
      if (!regular(again) || info.dev !== again.dev || info.ino !== again.ino || info.ctimeMs !== again.ctimeMs) continue;
      await unlink(path);
      bytes += info.size;
    } catch { /* Se il file è cambiato o non è leggibile lo conserviamo. */ }
  }
  return bytes;
}

function percentage(used, total) {
  return Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 && used <= total
    ? Math.round(1000 * used / total) / 10 : null;
}

function cpu(text) {
  // Linux include già guest e guest_nice in user e nice.
  const ticks = /^cpu[ \t]+([^\n]+)/m.exec(text)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  return ticks?.length === 8 && ticks.every(n => Number.isSafeInteger(n) && n >= 0) ? ticks : null;
}

export function measure({ before, after, memory, psi, disk, sampledAt, cleanedBytes = 0 }) {
  const a = cpu(before), b = cpu(after);
  const delta = a && b && b.map((n, i) => n - a[i]);
  let cpuPercent = null;
  if (delta && delta.every(n => n >= 0)) {
    const total = delta.reduce((x, y) => x + y, 0);
    cpuPercent = percentage(total - delta[3] - delta[4], total);
  }
  const totalKB = Number(/^MemTotal:\s+(\d+) kB/m.exec(memory)?.[1]);
  const availKB = Number(/^MemAvailable:\s+(\d+) kB/m.exec(memory)?.[1]);
  const memoryPercent = percentage(totalKB - availKB, totalKB);
  const availableMB = memoryPercent === null ? null : Math.floor(availKB / 1024);
  const used = disk?.blocks - disk?.bfree;
  const diskPercent = percentage(used, used + disk?.bavail);
  const some = Number(/^some\s+avg10=(\d+(?:\.\d+)?)\s/m.exec(psi)?.[1]);
  const pressure = some >= 0 && some <= 100 ? some : null;
  const warnings = [];
  if (cpuPercent === null) warnings.push('CPU non rilevata.');
  else if (cpuPercent >= 90) warnings.push('CPU al 90% o più nel secondo campionato.');
  if (memoryPercent === null) warnings.push('Memoria non rilevata.');
  else if (memoryPercent >= 90 || availableMB < 256) warnings.push('Poca RAM disponibile.');
  if (diskPercent === null) warnings.push('Disco non rilevato.');
  else if (diskPercent >= 90) warnings.push('Disco pieno almeno al 90%.');
  if (pressure === null) warnings.push('Pressione sulla memoria non rilevata.');
  else if (pressure >= 5) warnings.push('Attese per la memoria elevate negli ultimi 10 secondi.');
  return { sampledAt, cpuPercent, availableMB, memoryPercent, diskPercent, pressure, warnings, cleanedBytes };
}

async function publish(path, data) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  try { await rename(tmp, path); }
  catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

export async function saveHealth(dir, sample) {
  await checkDirectory(dir, true);
  const latest = join(dir, 'health.json');
  const archive = join(dir, 'health-history.json');
  const [last, past] = await Promise.all([maybeStat(latest), maybeStat(archive)]);
  if ((last && !regular(last)) || (past && !regular(past))) throw Error('File delle misure non sicuro.');
  const history = await readJson(archive, past, 32_768).catch(() => null);
  const keep = Array.isArray(history) ? history.slice(-23).filter(row =>
    typeof row?.sampledAt === 'string' && Array.isArray(row.warnings) && JSON.stringify(row).length <= 800) : [];
  await publish(archive, [...keep, sample]);
  await publish(latest, sample);
}

async function run() {
  if (process.platform !== 'linux' || process.getuid() === 0) throw Error('Usa un utente Linux senza privilegi.');
  const dir = join(homedir(), '.local', 'share', 'uculu-switcher');
  await checkDirectory(dir, true);
  const proc = name => readFile('/proc/' + name, 'utf8').catch(() => '');
  const before = await proc('stat');
  await sleep(1000);
  const [after, memory, psi, disk] = await Promise.all([
    proc('stat'), proc('meminfo'), proc('pressure/memory'), statfs(dir).catch(() => null),
  ]);
  const sample = measure({ before, after, memory, psi, disk, sampledAt: new Date().toISOString() });
  try { sample.cleanedBytes = await cleanEditor(import.meta.dirname, Date.now()); }
  catch { sample.warnings.push('Controllo dei file temporanei saltato.'); }
  await saveHealth(dir, sample);
}

if (import.meta.main) {
  run().catch(() => {
    console.error('Manutenzione interrotta. Verifica utente, percorso e permessi dello Switcher.');
    process.exitCode = 1;
  });
}
