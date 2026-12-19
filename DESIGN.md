# DESIGN

## How it works

Every sample question in the brief has the same shape: *recall something by date, then check whether it is still true.* So the agent is built around a memory that is exact about time, and a search tool that can ask "what changed since then?".

```
message ─► recall (code, a few ms) ─► model loop (one tool) ─► streamed answer ─► save
            dates  → day ranges      web_search: several queries
            topic  → full-text       per call, run in parallel,
            misses → stated          each with an optional "since" date
```

1. **Recall.** Code turns "last Tuesday" or "3 November" into calendar days in the user's timezone and fetches those days from SQLite. Keywords are matched against all history with FTS5. If a named date has nothing stored, that fact is passed on too.
2. **Model loop.** The model sees the rules, the time, the recalled exchanges and the live chat. It may call `web_search`, at most 4 steps; the last step has no tool, so a turn always ends in an answer.
3. **Save.** The exchange is stored with its instant, the user's local date, the searches it ran and the sources it used.

## Why this way

- **Memory is context, not a tool.** The brief says one tool. It is also faster (no extra round-trip) and safer: the model cannot forget to look.
- **Dates are resolved by code.** Models are unreliable at date arithmetic; a tested function is not. It is past-biased, and returns both candidates when a phrase is ambiguous ("last Tuesday" said on a Thursday).
- **The local date is stored at write time.** "On 3 November" means the user's calendar day, so recall is an index lookup, not timezone maths.
- **Evidence is remembered, not only the answer.** Old searches and sources come back with the old answer, so "is that still correct?" re-checks the same claims.
- **Misses are explicit.** "Nothing is stored for 5 Nov; nearest are 3 and 6 Nov" stops the model inventing a past.
- **The server numbers the sources.** The model cites `[n]`; the page links only numbers that exist. Model output is HTML-escaped before rendering.
- **Speed.** No planner call, a fast model on low reasoning, parallel queries, streaming. Each answer shows its own timings.
- **The turn is an event stream.** Server, seed script and tests consume the same generator, so 42 tests run the real loop with no API keys.

## Considered and rejected

- **Embeddings or a vector DB.** "On 3 November" is a range query, not a similarity query. It also adds a key and latency. FTS5 covers topics at this scale.
- **A planner model call before answering.** Adds a model round-trip to every turn to do what a small tested function does exactly.
- **Provider built-in search.** A black box: no control over date filters, and no stored record of what was searched.
- **Rolling summaries of old chats.** They lose the dates and exact wording these questions depend on.
- **Next.js, an agent framework, a native SQLite package.** More to install, less to explain. `node:sqlite` compiles nothing.

## Known limits

Date phrases are English and rule-based; anything unparsed falls back to topic match. Topic match is by keyword, so a paraphrase with no shared words is missed. Search reads page excerpts, not full pages. Single user.

## With another week

1. **An eval set**: 50 dated questions over a seeded history, scored for recall, citation validity and latency, run on every change.
2. **A claim ledger**: after each answer, extract (thing, attribute, value, source, date) in the background, so "what changed" compares values, not prose.
3. **Hybrid recall**: embeddings beside FTS5 for paraphrases.
4. **Proactive re-checks**: re-run remembered answers on a schedule and speak up only when a fact changes.
