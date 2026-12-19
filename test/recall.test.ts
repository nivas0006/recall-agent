import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/memory/store.ts';
import { keywords, recall } from '../src/memory/recall.ts';
import { localDate } from '../src/memory/time.ts';
import { renderMemory } from '../src/prompt.ts';
import { ist, IST } from './helpers.ts';

const NOW = ist('2026-11-10T21:30:00'); // Tuesday

function seeded(): MemoryStore {
  const store = new MemoryStore(':memory:');
  const add = (at: string, sessionId: string, question: string, answer: string) =>
    store.saveTurn({
      sessionId,
      askedAt: ist(at),
      tz: IST,
      localDate: localDate(ist(at), IST),
      question,
      answer,
      searches: [{ query: question, since: null }],
      sources: [{ n: 1, title: 'Example', url: 'https://example.com/pricing', publishedDate: null }],
    });
  add('2026-11-03T14:02:00', 's1', 'Which managed Postgres hosting is cheapest for a small app?', 'Neon starts free; Supabase Pro is $25 a month [1].');
  add('2026-11-03T14:10:00', 's1', 'Does Neon support branching?', 'Yes, database branching is a core Neon feature [1].');
  add('2026-11-06T09:00:00', 's2', 'Best way to learn Rust ownership?', 'Read the Rust book chapter on ownership.');
  add('2026-11-09T11:00:00', 's3', 'Shortlist 5 CRM tools for a 20-person sales team', 'HubSpot, Pipedrive, Zoho CRM, Salesforce Starter and Close [1].');
  return store;
}

const ask = (store: MemoryStore, message: string, sessionId = 'new') => recall(store, { message, sessionId, now: NOW, tz: IST });

test('keywords drop filler and talk about the conversation itself', () => {
  assert.deepEqual(keywords('Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?'), ['postgres', 'hosting', 'pricing']);
});

test('recall by date: everything asked that day comes back', () => {
  const r = ask(seeded(), 'What did I ask you on 3 November? Is your answer still correct today?');
  assert.equal(r.hits.length, 1);
  assert.deepEqual(r.hits[0]!.turns.map((t) => t.question), [
    'Which managed Postgres hosting is cheapest for a small app?',
    'Does Neon support branching?',
  ]);
  assert.equal(r.misses.length, 0);
});

test('recall by weekday: "On Monday we shortlisted…" finds Monday\'s shortlist', () => {
  const r = ask(seeded(), 'On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing since?');
  assert.equal(r.hits[0]!.range.from, '2026-11-09');
  assert.match(r.hits[0]!.turns[0]!.answer, /HubSpot/);
});

test('a date with nothing stored is reported as a miss, with the nearest days', () => {
  const r = ask(seeded(), 'What did I ask you on 5 November?');
  assert.equal(r.hits.length, 0);
  assert.equal(r.misses[0]!.range.from, '2026-11-05');
  assert.deepEqual(r.misses[0]!.nearest, { before: '2026-11-03', after: '2026-11-06' });
  // The model is told plainly, so it does not make something up.
  assert.match(renderMemory(r), /NOTHING is stored for "5 November"/);
});

test('recall by topic works without any date', () => {
  const r = ask(seeded(), 'Has the Postgres hosting pricing changed?');
  assert.equal(r.refs.length, 0);
  assert.match(r.topic[0]!.question, /Postgres hosting/);
});

test('a wrong date still finds the conversation by topic', () => {
  // The CRM shortlist was on Monday, not Friday.
  const r = ask(seeded(), 'On Friday we shortlisted CRM tools for our sales team. Any news?');
  assert.equal(r.hits[0]!.range.from, '2026-11-06'); // Friday's (unrelated) chat is shown…
  assert.match(r.topic[0]!.question, /CRM tools/); // …and so is the real one, with its real date
  assert.match(renderMemory(r), /Mon 9 Nov 2026, 11:00/);
});

test('an unrelated question recalls nothing by topic', () => {
  const r = ask(seeded(), 'What is the boiling point of water at altitude?');
  assert.equal(r.topic.length, 0);
  assert.equal(r.hits.length, 0);
});

test('one shared word is not enough to count as the same topic', () => {
  const r = ask(seeded(), 'Which team won the cricket match?'); // shares only "team"
  assert.equal(r.topic.length, 0);
});

test('exchanges already in the live chat are not recalled twice', () => {
  const store = seeded();
  const live = new Set(store.sessionTurns('s1').map((t) => t.id));
  const r = recall(store, { message: 'Is the Postgres hosting pricing still right?', sessionId: 's1', now: NOW, tz: IST, inContextIds: live });
  assert.equal(r.topic.length, 0);
});

test('the memory block shows date, question, answer, searches and sources', () => {
  const block = renderMemory(ask(seeded(), 'What did I ask you on 3 November?'));
  assert.match(block, /"3 November" = Tue 3 Nov 2026/);
  assert.match(block, /\[Tue 3 Nov 2026, 14:02\] The user asked: "Which managed Postgres hosting/);
  assert.match(block, /You answered: Neon starts free/);
  assert.match(block, /Searches you ran then:/);
  assert.match(block, /https:\/\/example\.com\/pricing/);
});

test('an empty store says so', () => {
  const block = renderMemory(ask(new MemoryStore(':memory:'), 'What did I ask you on 3 November?'));
  assert.match(block, /NOTHING is stored/);
  assert.match(block, /No conversations are stored at all/);
});
