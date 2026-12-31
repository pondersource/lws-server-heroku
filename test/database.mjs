import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** A new, empty database on the server of TEST_DATABASE_URL, whose user may create databases. */
export async function createDatabase() {
  const address = process.env.TEST_DATABASE_URL;
  if (!address) { throw new Error('Set TEST_DATABASE_URL to a local Postgres whose user may create databases.'); }
  const name = 'lws_test_' + randomUUID().replaceAll('-', '');
  const run = async statement => {
    const client = new pg.Client(address);
    await client.connect();
    try { await client.query(statement); } finally { await client.end(); }
  };
  await run(`CREATE DATABASE ${name}`);
  const url = new URL(address);
  url.pathname = '/' + name;
  return { url: url.href, drop: () => run(`DROP DATABASE ${name} WITH (FORCE)`) };
}
