import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { MemoryStore } from '../src/memory/store.ts';
import { createApp } from '../src/server.ts';
import { fakeSearch, ist, scriptedModel, type ScriptStep } from './helpers.ts';

/** Start the real server on a free port with a scripted model. */
async function start(script: ScriptStep[], now = ist('2026-11-10T21:30:00')) {
  const store = new MemoryStore(':memory:');
  const app = createApp({
    store,
    model: scriptedModel(script),
    modelName: 'test:model',
    search: fakeSearch({ 'neon pricing': [{ url: 'https://neon.com/pricing', title: 'Neon pricing', content: 'Free tier', publishedDate: null }] }),
    now: () => now,
  });
  await new Promise<void>((resolve) => app.listen(0, resolve));
  const base = `http://localhost:${(app.address() as AddressInfo).port}`;
  return { base, store, close: () => new Promise((resolve) => app.close(resolve)) };
}

const chat = (base: string, body: unknown) =>
  fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Parse a finished event stream into its events. */
async function events(res: Response): Promise<{ type: string; [k: string]: unknown }[]> {
  return (await res.text())
    .split('\n\n')
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.split('\n').find((l) => l.startsWith('data: '))!.slice(6)));
}

test('POST /api/chat streams a turn as events and saves it under the user\'s local date', async () => {
  const s = await start([{ search: [{ query: 'neon pricing' }] }, { text: 'Neon has a free tier [1].' }]);
  try {
    const res = await chat(s.base, { message: 'Neon pricing?', sessionId: 'abc', tz: 'Asia/Kolkata' });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const all = await events(res);
    assert.deepEqual(all.map((e) => e.type), ['search', 'sources', 'delta', 'delta', 'done']);

    const history = (await (await fetch(`${s.base}/api/session?sessionId=abc`)).json()) as { model: string; turns: { answer: string; sources: unknown[] }[] };
    assert.equal(history.model, 'test:model');
    assert.equal(history.turns[0]!.answer, 'Neon has a free tier [1].');
    assert.equal(history.turns[0]!.sources.length, 1);
    assert.equal(s.store.sessionTurns('abc')[0]!.localDate, '2026-11-10');
  } finally {
    await s.close();
  }
});

test('the same instant is stored under a different day for a user in another timezone', async () => {
  // 21:30 on 10 Nov in India is 01:00 on 11 Nov in Tokyo.
  const s = await start([{ text: 'Hello there.' }]);
  try {
    await (await chat(s.base, { message: 'hi', sessionId: 'tokyo', tz: 'Asia/Tokyo' })).text();
    assert.equal(s.store.sessionTurns('tokyo')[0]!.localDate, '2026-11-11');
  } finally {
    await s.close();
  }
});

test('bad input is rejected before any model call', async () => {
  const s = await start([{ text: 'unused' }]);
  try {
    assert.equal((await chat(s.base, { message: '   ', sessionId: 'abc' })).status, 400);
    assert.equal((await chat(s.base, { message: 'hi', sessionId: '../etc' })).status, 400);
    assert.equal((await fetch(`${s.base}/api/chat`, { method: 'POST', body: '{not json' })).status, 400);
    assert.equal(s.store.count(), 0);
  } finally {
    await s.close();
  }
});

test('the page is served, and nothing outside public/ can be read', async () => {
  const s = await start([{ text: 'unused' }]);
  try {
    const page = await fetch(`${s.base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Recall/);
    assert.equal((await fetch(`${s.base}/app.js`)).status, 200);
    assert.equal((await fetch(`${s.base}/..%2Fpackage.json`)).status, 404);
    assert.equal((await fetch(`${s.base}/.env`)).status, 404);
  } finally {
    await s.close();
  }
});
