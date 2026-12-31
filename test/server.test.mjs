import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createDatabase } from './database.mjs';

const port = 3957, base = `http://localhost:${port}/`;
const login = { email: 'alice@example.test', password: 'only-for-this-test' };
let database, child;

async function start(SIGNUP) {
  child = spawn(process.execPath, [ '--max-old-space-size=256', 'start.mjs' ], { stdio: [ 'ignore', 'ignore', 'inherit' ],
    env: { ...process.env, DATABASE_URL: database.url, BASE_URL: base, PORT: port, SIGNUP, LOG_LEVEL: 'error' }});
  for (let i = 0; i < 300; i++) {
    assert.equal(child.exitCode, null, 'the server stopped');
    try { if ((await fetch(base)).ok) { return; } } catch { /* starting */ }
    await new Promise(resolve => { setTimeout(resolve, 200); });
  }
  throw new Error('The server did not start within a minute.');
}
async function stop() {
  if (child?.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); }
}
async function post(url, body, token) {
  const response = await fetch(url, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', accept: 'application/json', ...token && { authorization: `CSS-Account-Token ${token}` }}});
  return { status: response.status, body: await response.json() };
}
const controls = async token => (await (await fetch(base + '.account/', { headers: { accept: 'application/json',
  ...token && { authorization: `CSS-Account-Token ${token}` }}})).json()).controls;

before(async () => { database = await createDatabase(); await start('open'); });
after(async () => { await stop(); await database.drop(); });

test('anyone can make an account and a storage when sign-up is open', async () => {
  const { body: { authorization } } = await post((await controls()).account.create, {});
  const own = await controls(authorization);
  assert.equal((await post(own.password.create, login, authorization)).status, 200);
  const { body } = await post(own.account.pod, { name: 'alice' }, authorization);
  assert.equal(body.pod, base + 'alice/');
});

test('strangers cannot write in a storage, or read the root and the accounts', async () => {
  assert.equal((await fetch(base + 'alice/x', { method: 'PUT', body: 'x', headers: { 'content-type': 'text/plain' }})).status, 401);
  assert.equal((await fetch(base + 'nothing')).status, 401);
  assert.equal((await fetch(base + 'new/', { method: 'PUT' })).status, 401);
  for (const path of [ '.internal/accounts/', '.internal/idp/keys/' ]) {
    assert.ok([ 401, 403, 404 ].includes((await fetch(base + path)).status), path);
  }
});

test('advertises the storage and how to sign in', async () => {
  const described = await fetch(base + 'alice/', { headers: { accept: 'application/lws+cid' }});
  assert.equal((await described.json()).id, base + 'alice/');
  const protectedBy = await (await fetch(base + '.well-known/oauth-protected-resource/alice/')).json();
  assert.deepEqual(protectedBy.authorization_servers, [ base ]);
  assert.equal((await (await fetch(base + '.well-known/openid-configuration')).json()).issuer, base);
});

test('a restart keeps accounts, storages and signing keys, and can close sign-up', async () => {
  const keys = async () => (await fetch(base + '.oidc/jwks')).json();
  const profile = async () => (await fetch(base + 'alice/profile/card')).text();
  const before = [ await keys(), await profile() ];
  await stop();
  await start('closed');
  assert.deepEqual([ await keys(), await profile() ], before);
  const open = await controls();
  assert.equal(open.account?.create, undefined);
  assert.ok((await post(base + '.account/account/', {})).status >= 400);
  const signedIn = await post(open.password.login, login);
  assert.equal(signedIn.status, 200);
  assert.ok(Object.keys((await (await fetch((await controls(signedIn.body.authorization)).account.pod, {
    headers: { accept: 'application/json', authorization: `CSS-Account-Token ${signedIn.body.authorization}` }})).json()).pods).includes(base + 'alice/'));
});
