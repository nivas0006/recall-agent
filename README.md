# Recall

A chat agent with one tool, web search, and a memory that knows **what you asked and when**.

Built for the minimi hiring challenge. The design is explained in [DESIGN.md](DESIGN.md).

## Run it

Needs Node 22.13 or newer.

```bash
npm install
cp .env.example .env    # then fill in two keys (below)
npm run dev             # http://localhost:3000
```

Keys, both listed in `.env.example`:

| Key | What for |
| --- | --- |
| `TAVILY_API_KEY` | Web search. The free plan needs no card. |
| One of `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | The model. Use whichever you already have. |

## Things to try

- "Shortlist 5 CRM tools for a 20-person sales team, with current pricing."
- Then, in the same chat or a new one: "What did I ask you earlier today? Is your answer still correct?"
- Restart the server and ask again. Memory is on disk (`data/memory.db`).
- Ask about a day with no conversation: "What did I ask you on 1 January?" It says it has no record, and tells you the nearest day it does have.

Under each answer the page shows what the agent recalled, what it searched, the sources it cited, and how long each part took.

## Testing questions about the past

A fresh clone has no past, so "Last Tuesday I asked you about Postgres hosting" has nothing to find. Three ways to give it one:

1. **Seed it.** `npm run seed` asks three real questions through the real agent and dates them on last Monday, 3 November and last Tuesday. The answers are fetched now and only dated earlier, so a "has anything changed?" check will mostly say "unchanged".
2. **Move the clock.** Start with `AGENT_NOW=2026-11-02T10:00:00+05:30 npm run dev`, have a conversation, stop, and start again without `AGENT_NOW`. The conversation is now really in the past.
3. **Wait.** Chat today, ask tomorrow.

## Tests

```bash
npm test          # 42 tests, no API keys needed
npm run typecheck
```

The tests run the real agent loop, memory and HTTP server against a scripted model and a fake search engine. They cover the three sample questions from the challenge.

## Layout

```
src/
  index.ts          entry point: config, store, server
  config.ts         .env, model choice, the clock
  server.ts         three HTTP routes; a turn is streamed as Server-Sent Events
  agent.ts          one turn: recall -> model loop -> save
  prompt.ts         the instructions, and how memory is shown to the model
  search.ts         the one tool: batched, parallel web search with numbered sources
  memory/
    time.ts         "last Tuesday" -> calendar days (plain code, past-biased)
    store.ts        SQLite: every exchange with its timestamp, plus full-text search
    recall.ts       which past exchanges this message needs
public/             the chat page (no framework, no build step)
scripts/seed.ts     optional: create a dated history for testing
test/               time, recall, agent, server, renderer
```
