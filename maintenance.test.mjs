import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { cleanEditor, measure, saveHealth } from './maintenance.mjs';

const now = Date.UTC(2026, 11, 13);
const day = 86_400_000;
const sample = {
  sampledAt: new Date(now).toISOString(),
  before: 'cpu  100 0 50 200 30 1 4 0 22 0\ncpu0 12 0 0 1',
  after: 'cpu  120 0 60 250 40 1 9 5 35 0\ncpu0 16 0 0 1',
  memory: 'MemTotal:       4194304 kB\nMemFree:          10000 kB\nMemAvailable:   1048576 kB\n',
  psi: 'some avg10=1.23 avg60=2.40 avg300=0.11 total=234\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n',
  disk: { blocks: 110, bfree: 30, bavail: 20 },
};

async function sandbox(t) {
  const parent = resolve(tmpdir());
  const path = await mkdtemp(join(parent, 'uculu-maintenance-test-'));
  t.after(async () => {
    assert.equal(dirname(resolve(path)), parent);
    assert.match(basename(path), /^uculu-maintenance-test-[a-zA-Z0-9]+$/);
    await rm(path, { recursive: true, force: true });
  });
  return path;
}

test('Manutenzione calcola i delta CPU senza duplicare guest e usa MemAvailable, spazio utente e PSI some', () => {
  assert.deepEqual(measure(sample), {
    sampledAt: sample.sampledAt, cpuPercent: 40, availableMB: 1024, memoryPercent: 75,
    diskPercent: 80, pressure: 1.23, warnings: [], cleanedBytes: 0,
  });
});

test('Misure non rilevate o contatori azzerati rimangono sconosciuti', () => {
  const data = measure({ before: sample.after, after: sample.before, memory: 'MemFree: 512 kB' });
  for (const key of ['cpuPercent', 'memoryPercent', 'availableMB', 'pressure', 'diskPercent']) {
    assert.equal(data[key], null);
  }
  assert.equal(data.warnings.length, 4);
  assert.equal(measure({ ...sample, after: sample.before }).cpuPercent, null);
});

test('Manutenzione segnala CPU, memoria, disco e pressione elevati', () => {
  const data = measure({
    ...sample, after: 'cpu 200 0 50 200 30 1 4 0 22 0',
    memory: 'MemTotal: 1048576 kB\nMemAvailable: 8192 kB',
    disk: { blocks: 110, bfree: 20, bavail: 10 },
    psi: 'some avg10=5.00 avg60=2.20 avg300=2.20 total=1',
  });
  assert.equal(data.warnings.length, 4);
  assert.equal(data.availableMB, 8);
  assert.equal(data.cpuPercent, 100);
});

test('Già presenti 24 misure, una nuova sostituisce la più vecchia senza lasciare temporanei', async t => {
  const dir = join(await sandbox(t), 'dati');
  for (let i = 0; i < 26; i++) {
    await saveHealth(dir, measure({ ...sample, sampledAt: new Date(now + i * 3600_000).toISOString() }));
  }
  const [history, current] = await Promise.all(['health-history.json', 'health.json']
    .map(async name => JSON.parse(await readFile(join(dir, name), 'utf8'))));
  assert.equal(history.length, 24);
  assert.deepEqual(current, history.at(-1));
  assert.equal(history[0].sampledAt, new Date(now + 2 * 3600_000).toISOString());
  assert.deepEqual((await readdir(dir)).sort(), ['health-history.json', 'health.json']);
});

test('La pulizia è limitata ai temporanei privati dell’editor più vecchi di sette giorni', async t => {
  const dir = await sandbox(t);
  const data = '{"mode":"watch","intervalSeconds":60,"profiles":[]}';
  const tmp = () => 'config-' + randomUUID() + '.tmp';
  const stale = tmp(), edge = tmp(), invalid = tmp(), linked = tmp(), nested = tmp();
  const sub = join(dir, 'profiles');
  await mkdir(sub);
  const files = [stale, edge, invalid, linked, 'config.json', 'config-other.tmp', 'Cookies', join('profiles', nested)];
  await Promise.all(files.map(async name => {
    const path = join(dir, name);
    await writeFile(path, name === invalid ? '{}' : data, { mode: 0o600 });
    const when = new Date(now - (name === edge ? 7 : 8) * day);
    await utimes(path, when, when);
  }));
  await link(join(dir, linked), join(dir, 'other'));
  assert.equal(await cleanEditor(dir, now), Buffer.byteLength(data));
  await assert.rejects(lstat(join(dir, stale)), { code: 'ENOENT' });
  for (const name of files.slice(1)) assert.ok((await lstat(join(dir, name))).isFile());
  assert.equal(await cleanEditor(dir, now), 0);
});

test('Un collegamento di directory non viene attraversato per scrivere o pulire file', async t => {
  const temp = await sandbox(t);
  const real = join(temp, 'real');
  const alias = join(temp, 'alias');
  await mkdir(real);
  await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(saveHealth(join(alias, 'dati'), measure(sample)));
  await assert.rejects(cleanEditor(alias, now));
  assert.deepEqual(await readdir(real), []);
});

test('Un file delle misure con collegamenti non viene sovrascritto', async t => {
  const dir = await sandbox(t);
  const other = join(dir, 'other');
  await writeFile(other, 'originale');
  await link(other, join(dir, 'health.json'));
  await assert.rejects(saveHealth(dir, measure(sample)));
  assert.equal(await readFile(other, 'utf8'), 'originale');
});
