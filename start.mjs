import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppRunner } from '@solid/community-server';

const { BASE_URL, DATABASE_URL, PORT = '3000', SIGNUP = 'closed', LOG_LEVEL = 'info' } = process.env;
const fail = message => { console.error(message); process.exit(1); };
if (!BASE_URL) { fail('Set BASE_URL to the public address of this server, such as https://lws.example.org/'); }
if (!DATABASE_URL) { fail('DATABASE_URL is missing. Add a Postgres database to this app.'); }
if (!['open', 'closed'].includes(SIGNUP)) { fail('SIGNUP must be "open" or "closed".'); }

const root = dirname(fileURLToPath(import.meta.url));
await new AppRunner().runCli(['node', 'lws', '-m', root, '-c', join(root, `config/${SIGNUP}.json`),
  '-b', BASE_URL, '-p', PORT, '-l', LOG_LEVEL]);
