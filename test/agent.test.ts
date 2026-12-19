import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTurn } from '../src/agent.ts';
import { MemoryStore } from '../src/memory/store.ts';
import type { AgentEvent } from '../src/types.ts';
import { collect, fakeSearch, ist, IST, scriptedModel } from './helpers.ts';

const page = (url: string, title: string, content = 'page text') => ({ url, title, content, publishedDate: null });

/** The instructions and messages the model actually received on its Nth call. */
function promptOf(model: ReturnType<typeof scriptedModel>, call = 0): string {
  return JSON.stringify(model.doStreamCalls[call]!.prompt);
}

const types = (events: AgentEvent[]) => events.map((e) => e.type);

test('a simple question is answered without searching, streamed, and saved', async () => {
  const store = new MemoryStore(':memory:');
  const model = scriptedModel([{ text: 'Paris is the capital of France.' }]);
  const search = fakeSearch({});

  const events = await collect(runTurn({ store, model, search }, { message: 'Capital of France?', sessionId: 's', tz: IST, now: ist('2026-11-10T10:00:00') }));

  assert.deepEqual(types(events), ['delta', 'delta', 'done']);
  assert.equal(search.calls.length, 0);
  const saved = store.sessionTurns('s');
  assert.equal(saved[0]!.answer, 'Paris is the capital of France.');
  assert.equal(saved[0]!.localDate, '2026-11-10');
});

test('a search turn: queries run in parallel, sources are numbered, everything is stored', async () => {
  const store = new MemoryStore(':memory:');
  const model = scriptedModel([
    { search: [{ query: 'neon pricing' }, { query: 'supabase pricing' }] },
    { text: 'Neon has a free tier [1]. Supabase Pro is $25 [2].' },
  ]);
  const search = fakeSearch({
    'neon pricing': [page('https://neon.com/pricing', 'Neon pricing')],
    'supabase pricing': [page('https://supabase.com/pricing', 'Supabase pricing'), page('https://neon.com/pricing', 'Neon pricing')],
  });

  const events = await collect(runTurn({ store, model, search }, { message: 'Compare Neon and Supabase pricing', sessionId: 's', tz: IST, now: ist('2026-11-03T14:00:00') }));

  assert.deepEqual(types(events), ['search', 'sources', 'delta', 'delta', 'done']);
  assert.equal(search.calls.length, 2);
  const done = events.at(-1) as Extract<AgentEvent, { type: 'done' }>;
  // The page both queries found appears once, with one number.
  assert.deepEqual(done.sources.map((s) => [s.n, s.url]), [[1, 'https://neon.com/pricing'], [2, 'https://supabase.com/pricing']]);
  assert.equal(done.metrics.searches, 2);
  const saved = store.sessionTurns('s')[0]!;
  assert.deepEqual(saved.searches.map((q) => q.query), ['neon pricing', 'supabase pricing']);
  assert.equal(saved.sources.length, 2);
});

test('the sample question: "What did I ask you on 3 November?" is answered from memory', async () => {
  const store = new MemoryStore(':memory:');
  // 3 November: a first conversation.
  await collect(
    runTurn(
      { store, model: scriptedModel([{ search: [{ query: 'postgres hosting pricing' }] }, { text: 'Neon is cheapest [1].' }]), search: fakeSearch({ 'postgres hosting pricing': [page('https://neon.com/pricing', 'Neon pricing')] }) },
      { message: 'Cheapest Postgres hosting?', sessionId: 'old', tz: IST, now: ist('2026-11-03T14:02:00') },
    ),
  );

  // 10 November: a new chat asks about that day.
  const model = scriptedModel([{ text: 'On Tuesday 3 November you asked about Postgres hosting.' }]);
  const events = await collect(runTurn({ store, model, search: fakeSearch({}) }, { message: 'What did I ask you on 3 November?', sessionId: 'new', tz: IST, now: ist('2026-11-10T21:30:00') }));

  const recalled = events[0] as Extract<AgentEvent, { type: 'recall' }>;
  assert.equal(recalled.type, 'recall');
  assert.deepEqual(recalled.dates, ['Tue 3 Nov 2026']);
  // The model was shown the old exchange, its date, and today's date.
  const prompt = promptOf(model);
  assert.match(prompt, /\[Tue 3 Nov 2026, 14:02\] The user asked: \\"Cheapest Postgres hosting\?\\"/);
  assert.match(prompt, /You answered: Neon is cheapest \[1\]\./);
  assert.match(prompt, /Today's date is 2026-11-10/);
});

test('a date with nothing stored tells the model so', async () => {
  const store = new MemoryStore(':memory:');
  const model = scriptedModel([{ text: 'I have no record of a conversation on that day.' }]);
  const events = await collect(runTurn({ store, model, search: fakeSearch({}) }, { message: 'What did I ask you on 3 November?', sessionId: 's', tz: IST, now: ist('2026-11-10T21:30:00') }));
  assert.equal(events[0]!.type, 'recall');
  assert.match(promptOf(model), /NOTHING is stored for \\"3 November\\"/);
});

test('follow-ups see the chat so far, and citation numbers keep counting', async () => {
  const store = new MemoryStore(':memory:');
  const search = fakeSearch({ a: [page('https://a.example', 'A')], b: [page('https://b.example', 'B')] });
  const now = ist('2026-11-10T10:00:00');
  await collect(runTurn({ store, model: scriptedModel([{ search: [{ query: 'a' }] }, { text: 'First answer [1].' }]), search }, { message: 'first', sessionId: 's', tz: IST, now }));

  const model = scriptedModel([{ search: [{ query: 'b' }] }, { text: 'Second answer [2].' }]);
  const events = await collect(runTurn({ store, model, search }, { message: 'second', sessionId: 's', tz: IST, now: now + 60_000 }));

  const prompt = promptOf(model);
  assert.match(prompt, /\[asked Tue 10 Nov 2026, 10:00\]\\nfirst/); // earlier question, with when it was asked
  assert.match(prompt, /First answer \[1\]\./); // earlier answer is in context
  assert.match(prompt, /\[1\] A <https:\/\/a\.example>/); // with its source list
  const done = events.at(-1) as Extract<AgentEvent, { type: 'done' }>;
  assert.deepEqual(done.sources.map((s) => s.n), [2]); // [1] is never reused in this chat
});

test('a failed query does not fail the turn; the model is told which one failed', async () => {
  const store = new MemoryStore(':memory:');
  const model = scriptedModel([{ search: [{ query: 'works' }, { query: 'broken' }] }, { text: 'Partial answer [1]. I could not check the second item.' }]);
  const search = fakeSearch({ works: [page('https://ok.example', 'OK')] }, ['broken']);

  const events = await collect(runTurn({ store, model, search }, { message: 'check two things', sessionId: 's', tz: IST, now: ist('2026-11-10T10:00:00') }));

  assert.equal(events.at(-1)!.type, 'done');
  // The second model call received the tool result, including the failure.
  assert.match(promptOf(model, 1), /search engine unavailable/);
});

test('a model that keeps searching is cut off and made to answer', async () => {
  const store = new MemoryStore(':memory:');
  // Only ever searches. The loop must still stop.
  const model = scriptedModel([{ search: [{ query: 'again' }] }]);
  const events = await collect(runTurn({ store, model, search: fakeSearch({}) }, { message: 'loop', sessionId: 's', tz: IST, now: ist('2026-11-10T10:00:00') }));

  assert.equal(model.doStreamCalls.length, 4); // MAX_STEPS
  assert.deepEqual(model.doStreamCalls.at(-1)!.toolChoice, { type: 'none' }); // last step: no tool
  assert.equal(events.at(-1)!.type, 'error'); // nothing was said, so nothing is saved
  assert.equal(store.count(), 0);
});

test('a model error becomes an error event, and nothing is saved', async () => {
  const store = new MemoryStore(':memory:');
  const model = scriptedModel([]);
  model.doStream = async () => {
    throw new Error('401 invalid api key');
  };
  const events = await collect(runTurn({ store, model, search: fakeSearch({}) }, { message: 'hi', sessionId: 's', tz: IST, now: ist('2026-11-10T10:00:00') }));
  assert.equal(events.at(-1)!.type, 'error');
  assert.match((events.at(-1) as Extract<AgentEvent, { type: 'error' }>).message, /API key/);
  assert.equal(store.count(), 0);
});

test('stopping mid-answer saves nothing: half an answer is not a memory', async () => {
  const store = new MemoryStore(':memory:');
  const abort = new AbortController();
  const model = scriptedModel([{ text: 'A long answer that the user stops halfway through.' }]);
  const events: AgentEvent[] = [];
  for await (const e of runTurn({ store, model, search: fakeSearch({}) }, { message: 'hi', sessionId: 's', tz: IST, now: ist('2026-11-10T10:00:00'), signal: abort.signal })) {
    events.push(e);
    if (e.type === 'delta') abort.abort(); // the user pressed Stop after the first words
  }
  assert.ok(!types(events).includes('done'));
  assert.equal(store.count(), 0);
});
