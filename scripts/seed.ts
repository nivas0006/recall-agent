/**
 * Optional: give the agent a past, so time-based questions can be tested today.
 *
 * A fresh clone has no memory, so "What did I ask you on 3 November?" has
 * nothing to find. This script asks three real questions through the real
 * agent (real model, real search) and stamps them on earlier dates.
 *
 * The answers are fetched now and only dated earlier. That is fine for testing
 * recall; it means a "has anything changed since?" check will mostly report
 * "unchanged". Use AGENT_NOW (see README) for a fully honest timeline.
 *
 *   npm run seed
 */
import { runTurn } from '../src/agent.ts';
import { ConfigError, loadConfig, now } from '../src/config.ts';
import { MemoryStore } from '../src/memory/store.ts';
import { resolveTimeRefs } from '../src/memory/time.ts';
import { tavily } from '../src/search.ts';

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

// The dates come from the agent's own date resolver, so each conversation
// lands exactly where the matching test question will look for it.
const PAST = [
  { phrase: 'Monday', time: '11:05', session: 'seed-crm', question: 'We are a 20-person sales team. Shortlist 5 CRM tools for us, with current pricing per user.' },
  { phrase: '3 November', time: '15:40', session: 'seed-node', question: 'What is the latest Node.js LTS release, and when does it reach end of life?' },
  { phrase: 'last Tuesday', time: '10:20', session: 'seed-postgres', question: 'Compare managed Postgres hosting prices for a small production app: Neon, Supabase and AWS RDS.' },
];

try {
  const config = loadConfig();
  const store = new MemoryStore(config.dbPath);
  const deps = { store, model: config.model, search: tavily(config.tavilyKey) };

  for (const item of PAST) {
    if (store.sessionTurns(item.session).length > 0) {
      console.log(`Already seeded: ${item.session}`);
      continue;
    }
    const date = resolveTimeRefs(item.phrase, now(), tz)[0]?.ranges[0]?.from;
    if (!date) throw new Error(`Could not resolve "${item.phrase}"`);
    // A wall-clock time on that date, in this machine's timezone.
    const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
    const [hh = 0, mm = 0] = item.time.split(':').map(Number);
    const at = new Date(y, m - 1, d, hh, mm).getTime();

    console.log(`\n── ${date} ${item.time}  ${item.question}`);
    for await (const event of runTurn(deps, { message: item.question, sessionId: item.session, tz, now: at })) {
      if (event.type === 'delta') process.stdout.write(event.text);
      if (event.type === 'error') throw new Error(event.message);
    }
    console.log();
  }

  console.log('\nSeeded. Start the app (npm run dev) and try, in a new chat:');
  console.log('  • On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?');
  console.log('  • What did I ask you on 3 November? Is your answer still correct today?');
  console.log('  • Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?\n');
  store.close();
} catch (err) {
  console.error(`\nSeed failed: ${err instanceof ConfigError || err instanceof Error ? err.message : err}\n`);
  process.exit(1);
}
