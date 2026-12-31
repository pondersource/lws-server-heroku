import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import community from '@solid/community-server';
import pg from 'pg';
import { PostgresDataAccessor } from '../dist/index.js';
import { createDatabase } from './database.mjs';

const { arrayifyStream, guardStream, guardedStreamFrom, NotFoundHttpError, RepresentationMetadata } = community;
const base = 'http://localhost/pod/';
const id = name => ({ path: base + name });
const meta = (name, type) => new RepresentationMetadata(id(name), type);
const read = async name => Buffer.concat(await arrayifyStream(await accessor.getData(id(name))));
let accessor, database;

before(async () => {
  database = await createDatabase();
  process.env.ACCESSOR_TEST_URL = database.url;
  accessor = new PostgresDataAccessor('ACCESSOR_TEST_URL', 1000);
  await accessor.writeContainer({ path: base }, new RepresentationMetadata({ path: base }));
});
after(() => database.drop());

test('returns the same bytes, type, size and date', async () => {
  const bytes = Buffer.from([ 0, 255, 10, 13, 92, 128 ]);
  await accessor.writeDocument(id('a.bin'), guardedStreamFrom([ bytes ]), meta('a.bin', 'image/png'));
  assert.deepEqual(await read('a.bin'), bytes);
  const metadata = await accessor.getMetadata(id('a.bin'));
  assert.equal(metadata.contentType, 'image/png');
  assert.equal(metadata.get(community.POSIX.terms.size).value, '6');
  assert.ok(Date.now() - new Date(metadata.get(community.DC.terms.modified).value) < 10000);
});

test('keeps an empty document', async () => {
  await accessor.writeDocument(id('empty'), guardedStreamFrom([]), meta('empty', 'text/plain'));
  assert.equal((await read('empty')).length, 0);
});

test('lists only direct children', async () => {
  await accessor.writeContainer(id('sub/'), meta('sub/'));
  await accessor.writeDocument(id('sub/deep'), guardedStreamFrom([ 'x' ]), meta('sub/deep', 'text/plain'));
  const children = [];
  for await (const child of accessor.getChildren({ path: base })) { children.push(child.identifier.value); }
  assert.deepEqual(children, [ base + 'a.bin', base + 'empty', base + 'sub/' ]);
});

test('an upload that is cut off or too large leaves the old version', async () => {
  await accessor.writeDocument(id('note'), guardedStreamFrom([ 'old' ]), meta('note', 'text/plain'));
  const broken = guardStream(Readable.from((async function* () { yield 'ne'; throw new Error('cut off'); })()));
  await assert.rejects(accessor.writeDocument(id('note'), broken, meta('note', 'text/html')), /cut off/);
  await assert.rejects(accessor.writeDocument(id('note'), guardedStreamFrom([ Buffer.alloc(1001) ]), meta('note', 'text/html')),
    error => error.statusCode === 413);
  assert.equal(String(await read('note')), 'old');
  assert.equal((await accessor.getMetadata(id('note'))).contentType, 'text/plain');
});

test('deletes, and reports what is not there', async () => {
  await accessor.deleteResource(id('note'));
  for (const attempt of [ accessor.getData(id('note')), accessor.getMetadata(id('note')), accessor.deleteResource(id('note')),
    accessor.writeMetadata(id('note'), meta('note')) ]) {
    await assert.rejects(attempt, error => NotFoundHttpError.isInstance(error));
  }
});

test('survives losing its database connections', async () => {
  const admin = new pg.Client(database.url);
  await admin.connect();
  await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()');
  await admin.end();
  await new Promise(resolve => { setTimeout(resolve, 200); });
  assert.equal((await read('a.bin')).length, 6);
});
