import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { botName } from './setup.mjs';

const state = new URL('./setup-state.json', import.meta.url);
const pair = new URL('./pair.txt', import.meta.url);
if (existsSync(state) || existsSync(pair)) {
  console.error('Abbinamento già presente o in corso. Controlla lo stato prima di proseguire.');
  process.exitCode = 1;
} else {
  const bot = botName();
  const nonce = randomBytes(18).toString('base64url');
  writeFileSync(pair, nonce, { flag: 'wx', mode: 0o600 });
  console.log('Apri il link solo nel tuo account Telegram e premi Avvia. Non condividerlo.');
  console.log('https://t.me/' + bot + '?start=' + nonce);
}
