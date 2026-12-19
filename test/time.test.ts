import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTimeRefs } from '../src/memory/time.ts';
import { ist, IST } from './helpers.ts';

// "Now" for most tests: Tuesday 10 November 2026, 21:30 in India.
const NOW = ist('2026-11-10T21:30:00');

/** The resolved ranges as "from..to" strings, for compact assertions. */
function days(text: string, now = NOW, tz = IST): string[] {
  return resolveTimeRefs(text, now, tz).flatMap((ref) => ref.ranges.map((r) => (r.from === r.to ? r.from : `${r.from}..${r.to}`)));
}

test('the three sample questions from the challenge', () => {
  assert.deepEqual(days('On Monday we shortlisted 5 CRM tools for a 20-person sales team.'), ['2026-11-09']);
  assert.deepEqual(days('What did I ask you on 3 November? Is your answer still correct today?'), ['2026-11-03']);
  assert.deepEqual(days('Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?'), ['2026-11-03']);
});

test('a bare weekday means the most recent one before today', () => {
  assert.deepEqual(days('what did we discuss on Friday'), ['2026-11-06']);
  assert.deepEqual(days('Tuesday you said something about Redis'), ['2026-11-03']); // not today
});

test('"last Tuesday" said on a Thursday offers both possible Tuesdays', () => {
  const thursday = ist('2026-11-12T10:00:00');
  assert.deepEqual(days('last Tuesday I asked about Postgres', thursday), ['2026-11-10', '2026-11-03']);
  // Said on a Monday there is only one candidate: the Tuesday of last week.
  const monday = ist('2026-11-09T10:00:00');
  assert.deepEqual(days('last Tuesday I asked about Postgres', monday), ['2026-11-03']);
});

test('explicit dates in several spellings', () => {
  assert.deepEqual(days('on 2026-11-03'), ['2026-11-03']);
  assert.deepEqual(days('on Nov 3rd'), ['2026-11-03']);
  assert.deepEqual(days('the 3rd of November 2026'), ['2026-11-03']);
  assert.deepEqual(days('on October 28, 2026'), ['2026-10-28']);
});

test('a date with no year is the most recent one in the past', () => {
  assert.deepEqual(days('on 25 December'), ['2025-12-25']);
  assert.deepEqual(days('on 31 February'), []); // not a real date
});

test('relative days and ranges', () => {
  assert.deepEqual(days('what did I ask yesterday'), ['2026-11-09']);
  assert.deepEqual(days('the day before yesterday'), ['2026-11-08']);
  assert.deepEqual(days('3 days ago you told me'), ['2026-11-07']);
  assert.deepEqual(days('last week we compared laptops'), ['2026-11-02..2026-11-08']);
  assert.deepEqual(days('earlier this week'), ['2026-11-09..2026-11-10']);
  assert.deepEqual(days('in October we talked about hiring'), ['2026-10-01..2026-10-31']);
  assert.deepEqual(days('last month'), ['2026-10-01..2026-10-31']);
  assert.deepEqual(days('two weeks ago'), ['2026-10-25..2026-10-29']);
});

test('things that are not memory lookups are ignored', () => {
  assert.deepEqual(days('Is your answer still correct today?'), []); // "today" means now
  assert.deepEqual(days('remind me next Friday'), []); // the future
  assert.deepEqual(days('this may be wrong, and 5 may be enough'), []); // "may" the verb
  assert.deepEqual(days('what will launch on 2026-12-01?'), []); // a future date
  assert.deepEqual(days('What is the capital of France?'), []);
});

test('several references in one message come back in reading order', () => {
  const refs = resolveTimeRefs('Yesterday and on 3 November I asked about pricing', NOW, IST);
  assert.deepEqual(refs.map((r) => r.phrase), ['Yesterday', '3 November']);
});

test('the day depends on the user\'s timezone', () => {
  // One instant: 01:30 on 11 Nov in India, still 12:00 on 10 Nov in Los Angeles.
  const instant = Date.parse('2026-11-10T20:00:00Z');
  assert.deepEqual(days('yesterday', instant, 'Asia/Kolkata'), ['2026-11-10']);
  assert.deepEqual(days('yesterday', instant, 'America/Los_Angeles'), ['2026-11-09']);
});

test('ranges that run past today stop at today', () => {
  assert.deepEqual(days('this month'), ['2026-11-01..2026-11-10']);
});
