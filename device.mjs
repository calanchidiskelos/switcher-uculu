// Adattato da Twitch Switcher 1.8.3, utils/twitch-auth.js.
// Autorizzazione separata per un'app Twitch pubblica, senza accesso al browser.
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createHelix } from './twitch.mjs';

const SESSION = join(homedir(), '.local', 'share', 'uculu-switcher', 'twitch.json');
const OAUTH = 'https://id.twitch.tv/oauth2';
const CLIENT_ID = /^[a-z0-9]{20,64}$/i;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const isToken = value => typeof value === 'string' && /^[!-~]{1,4096}$/.test(value);
const expires = value => Number.isSafeInteger(value) && value > 0;
const queues = new Map();

function reconnect() {
  return Object.assign(new Error('Autorizzazione Twitch assente o scaduta. Esegui node device.mjs LOGIN.'),
    { code: 'TWITCH_AUTH_REQUIRED' });
}

// Un token di rinnovo è monouso. Le schede condividono la stessa coda.
async function serial(file, task) {
  const previous = queues.get(file) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  queues.set(file, current);
  try { return await current; }
  finally { if (queues.get(file) === current) queues.delete(file); }
}

async function readSession(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 16384 ||
        (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw reconnect();
    const session = JSON.parse(await handle.readFile('utf8'));
    if (typeof session?.clientId !== 'string' || !CLIENT_ID.test(session.clientId) ||
        !isToken(session.accessToken) || !isToken(session.refreshToken) || !expires(session.expiresAt)) throw reconnect();
    return session;
  } catch {
    throw reconnect();
  } finally { await handle?.close(); }
}

async function saveSession(file, session) {
  const dir = dirname(file);
  const temp = join(dir, '.twitch-' + randomUUID());
  let handle;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022)))) {
      throw new Error();
    }
    handle = await open(temp, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(session) + '\n');
    await handle.sync();
    await handle.close();
    await rename(temp, file);
  } catch {
    if (handle) {
      await handle.close().catch(() => {});
      await unlink(temp).catch(() => {});
    }
    throw new Error('Impossibile salvare la sessione Twitch. Controlla la cartella personale e i permessi.');
  }
}

async function request(fetchImpl, url, fields, headers = {}) {
  const signal = AbortSignal.timeout(12_000);
  try {
    const response = await fetchImpl(url, {
      method: fields ? 'POST' : 'GET', body: fields ? new URLSearchParams(fields) : undefined,
      headers, redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, data, reset: response.headers?.get?.('Ratelimit-Reset') };
  } catch {
    throw new Error(signal.aborted ? 'Timeout Twitch.' : 'Connessione a Twitch non riuscita.');
  }
}

function tokenData(clientId, data, now) {
  if (!isToken(data?.access_token) || !isToken(data.refresh_token) || !expires(data.expires_in)) {
    throw new Error('Twitch ha restituito una sessione incompleta. Ripeti il collegamento.');
  }
  return {
    clientId, accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: now() + data.expires_in * 1000,
  };
}

async function validate(fetchImpl, session, now) {
  const { status, ok, data } = await request(fetchImpl, OAUTH + '/validate', null, {
    Authorization: 'OAuth ' + session.accessToken,
  });
  if (status === 401 || status === 403) throw reconnect();
  if (!ok || !expires(data?.expires_in)) throw new Error('Verifica di Twitch temporaneamente non disponibile.');
  if (data.client_id !== session.clientId || !data.login) throw reconnect();
  session.expiresAt = Math.min(session.expiresAt, now() + data.expires_in * 1000);
}

export async function loginDevice(clientId, {
  fetchImpl = globalThis.fetch, sessionFile = SESSION, now = Date.now, wait = sleep, onCode,
} = {}) {
  if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) {
    throw new Error('Inserisci il Client ID di una tua app Twitch di tipo Public.');
  }
  if (typeof onCode !== 'function') throw new Error('Serve un terminale per il codice Twitch.');
  const { ok, status, data } = await request(fetchImpl, OAUTH + '/device', { client_id: clientId, scopes: '' });
  if (!ok) throw new Error([400, 401, 403].includes(status)
    ? 'Twitch ha rifiutato il Client ID. Controlla che l’app sia di tipo Public.'
    : 'Twitch non ha avviato il collegamento. Riprova tra poco.');
  const invalid = new Error('Codice di attivazione Twitch non valido.');
  let url;
  try { url = new URL(data.verification_uri); } catch { throw invalid; }
  if (!['https://www.twitch.tv', 'https://twitch.tv'].includes(url.origin) || url.pathname !== '/activate' ||
      url.username || url.password || !isToken(data.device_code) || !expires(data.expires_in) ||
      typeof data.user_code !== 'string' || !/^[a-z0-9-]{4,32}$/i.test(data.user_code)) throw invalid;
  const deadline = now() + data.expires_in * 1000;
  let interval = expires(data.interval) ? data.interval * 1000 : 5000;
  onCode(url.origin + '/activate', data.user_code);
  while (now() < deadline) {
    await wait(Math.min(interval, deadline - now()));
    if (now() >= deadline) break;
    const answer = await request(fetchImpl, OAUTH + '/token', {
      client_id: clientId, device_code: data.device_code, grant_type: DEVICE_GRANT,
    });
    if (answer.ok) {
      const session = tokenData(clientId, answer.data, now);
      await validate(fetchImpl, session, now);
      return serial(sessionFile, () => saveSession(sessionFile, session));
    }
    const reason = answer.data?.message || answer.data?.error;
    if (reason === 'slow_down' || answer.status === 429) { interval += 5000; continue; }
    if (reason === 'authorization_pending') continue;
    if (reason === 'expired_token') break;
    throw new Error('Autorizzazione Twitch non completata. Riprova con node device.mjs LOGIN.');
  }
  throw new Error('Codice Twitch scaduto. Esegui di nuovo node device.mjs LOGIN.');
}

export function createDevice({ fetchImpl = globalThis.fetch, sessionFile = SESSION, now = Date.now } = {}) {
  let validToken, rejectedToken;
  let nextCheck = 0, resumeAt = 0;
  async function prepare() {
    let session = await readSession(sessionFile);
    if (session.accessToken === rejectedToken) throw reconnect();
    if (session.expiresAt <= now() + 30_000) {
      const result = await request(fetchImpl, OAUTH + '/token', {
        client_id: session.clientId, grant_type: 'refresh_token', refresh_token: session.refreshToken,
      });
      if ([400, 401, 403].includes(result.status)) {
        rejectedToken = session.accessToken;
        throw reconnect();
      }
      if (!result.ok) throw new Error('Rinnovo Twitch temporaneamente non disponibile.');
      session = tokenData(session.clientId, result.data, now);
      // Persiste subito il token ruotato, anche se la verifica successiva va in timeout.
      await saveSession(sessionFile, session);
      nextCheck = 0;
    }
    if (session.accessToken !== validToken || now() >= nextCheck) {
      const until = session.expiresAt;
      try { await validate(fetchImpl, session, now); }
      catch (error) {
        if (error.code === 'TWITCH_AUTH_REQUIRED') rejectedToken = session.accessToken;
        throw error;
      }
      if (session.expiresAt < until) await saveSession(sessionFile, session);
      validToken = session.accessToken;
      nextCheck = now() + 55 * 60_000;
    }
    return session;
  }
  return createHelix(async (resource, params) => {
    if (now() < resumeAt) throw new Error('Limite di richieste Twitch raggiunto. Attendi prima di riprovare.');
    const session = await serial(sessionFile, prepare);
    const result = await request(fetchImpl, 'https://api.twitch.tv/helix/' + resource + '?' + params, null, {
      'Client-Id': session.clientId, Authorization: 'Bearer ' + session.accessToken,
    });
    if (result.status === 401) {
      rejectedToken = session.accessToken;
      throw reconnect();
    }
    if (result.status === 429) {
      const reset = Number(result.reset) * 1000;
      resumeAt = Number.isFinite(reset) && reset > now() ? reset : now() + 60_000;
    }
    if (!result.ok) throw Object.assign(new Error('Twitch HTTP ' + result.status), { status: result.status });
    if (!Array.isArray(result.data?.data)) throw new Error('Formato della risposta Twitch non valido.');
    return result.data.data;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3 || process.argv[2].toUpperCase() !== 'LOGIN') {
      throw new Error('Uso: node device.mjs LOGIN');
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Apri un terminale interattivo per autorizzare Twitch.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let clientId;
    try { clientId = (await rl.question('Client ID della tua app Twitch Public (mai il segreto): ')).trim(); }
    finally { rl.close(); }
    await loginDevice(clientId, {
      onCode(url, code) {
        console.log('Apri ' + url + ' e inserisci il codice ' + code + '.');
        console.log('Controlla il nome dell’app e autorizza solo la tua richiesta. Non condividere il codice.');
      },
    });
    console.log('Twitch collegato. Questa sessione è separata da quella del browser.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
