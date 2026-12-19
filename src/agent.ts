/**
 * One turn of the agent, start to finish:
 *
 *   recall (code, ~1 ms)  ->  model loop with web_search  ->  save the exchange
 *
 * It is an async generator that yields events (recall, search, text, done).
 * The HTTP server, the seed script and the tests all consume the same stream,
 * so nothing here knows about HTTP.
 */
import { isStepCount, streamText, type LanguageModel, type ModelMessage } from 'ai';
import type { MemoryStore } from './memory/store.ts';
import { recall } from './memory/recall.ts';
import { formatDay, localDate, localTime } from './memory/time.ts';
import { buildInstructions, describeRecall } from './prompt.ts';
import { createSearchTool, SourceRegistry, type SearchProvider } from './search.ts';
import type { AgentEvent, SearchRecord, Turn } from './types.ts';

export interface AgentDeps {
  store: MemoryStore;
  model: LanguageModel;
  search: SearchProvider;
}

export interface TurnInput {
  message: string;
  sessionId: string;
  tz: string;
  now: number;
  signal?: AbortSignal;
}

const LIVE_TURNS = 6; // exchanges of the current chat sent word for word
const LIVE_ANSWER_CHARS = 3000;
// search -> (one follow-up search if there is a gap) -> answer.
const MAX_STEPS = 4;

/** An earlier answer in this chat, with its sources so the model can cite them again. */
function asAssistantMessage(t: Turn): string {
  const answer = t.answer.length > LIVE_ANSWER_CHARS ? `${t.answer.slice(0, LIVE_ANSWER_CHARS)} …[cut]` : t.answer;
  if (t.sources.length === 0) return answer;
  const list = t.sources.map((s) => `[${s.n}] ${s.title} <${s.url}>`).join('; ');
  return `${answer}\n\n(Sources shown to the user by the interface: ${list})`;
}

function friendly(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/api key|unauthor|401|403/i.test(message)) return `The model provider rejected the API key. Check .env. (${message})`;
  if (/429|rate limit|quota/i.test(message)) return `The model provider is rate-limiting this key. Wait a moment and try again. (${message})`;
  return `Something went wrong while answering: ${message}`;
}

export async function* runTurn(deps: AgentDeps, input: TurnInput): AsyncGenerator<AgentEvent> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  // 1. Memory. The model has no memory tool, so what it needs is fetched first.
  const live = deps.store.sessionTurns(input.sessionId, LIVE_TURNS);
  const memory = recall(deps.store, {
    message: input.message,
    sessionId: input.sessionId,
    now: input.now,
    tz: input.tz,
    inContextIds: new Set(live.map((t) => t.id)),
  });
  const recallMs = elapsed();
  const described = describeRecall(memory);
  if (described) yield { type: 'recall', ...described };

  // 2. Context: this chat's recent exchanges, then the new message.
  const messages: ModelMessage[] = [
    ...live.flatMap((t): ModelMessage[] => [
      // Stamped, because a chat can run for days and "when" is part of the question.
      { role: 'user', content: `[asked ${formatDay(t.localDate)}, ${localTime(t.askedAt, t.tz)}]\n${t.question}` },
      { role: 'assistant', content: asAssistantMessage(t) },
    ]),
    { role: 'user', content: input.message },
  ];

  // 3. The loop. Citation numbers continue from earlier in the chat.
  const lastNumber = Math.max(0, ...live.flatMap((t) => t.sources.map((s) => s.n)));
  const sources = new SourceRegistry(lastNumber + 1);
  const log: { searches: SearchRecord[]; searchMs: number } = { searches: [], searchMs: 0 };

  let answer = '';
  let firstTokenMs: number | null = null;
  let steps = 0;

  try {
    const result = streamText({
      model: deps.model,
      instructions: buildInstructions({ now: input.now, tz: input.tz, recall: memory }),
      messages,
      tools: { web_search: createSearchTool(deps.search, sources, log, input.signal) },
      stopWhen: isStepCount(MAX_STEPS),
      // On the last allowed step the tool is taken away, so the turn always
      // ends with an answer and never with a search nobody reads.
      prepareStep: ({ stepNumber }) => (stepNumber >= MAX_STEPS - 1 ? { toolChoice: 'none' as const } : undefined),
      // The facts come from search, so deep reasoning buys little and costs seconds.
      reasoning: 'low',
      abortSignal: input.signal,
      // Errors arrive in the stream below and are reported from there; this
      // only stops the SDK from also printing them to the console.
      onError: () => {},
    });

    for await (const part of result.stream) {
      switch (part.type) {
        case 'text-delta':
          if (firstTokenMs === null) firstTokenMs = elapsed();
          answer += part.text;
          yield { type: 'delta', text: part.text };
          break;
        case 'tool-call':
          if (part.toolName === 'web_search') {
            const queries = (part.input as { queries?: { query: string; since?: string }[] }).queries ?? [];
            yield { type: 'search', queries: queries.map((q) => ({ query: q.query, since: q.since ?? null })) };
          }
          break;
        case 'tool-result':
          yield { type: 'sources', sources: sources.list() };
          break;
        case 'finish-step':
          steps += 1;
          break;
        case 'error':
          throw part.error;
      }
    }
  } catch (err) {
    if (input.signal?.aborted) return; // the user left; nothing to report or save
    yield { type: 'error', message: friendly(err) };
    return;
  }

  if (input.signal?.aborted) return;
  if (answer.trim() === '') {
    yield { type: 'error', message: 'The model returned an empty answer. Please try again.' };
    return;
  }

  // 4. Save. Only finished exchanges become memory.
  const metrics = {
    recallMs,
    firstTokenMs,
    searchMs: Math.round(log.searchMs),
    totalMs: elapsed(),
    searches: log.searches.length,
    steps,
  };
  const turnId = deps.store.saveTurn({
    sessionId: input.sessionId,
    askedAt: input.now,
    tz: input.tz,
    localDate: localDate(input.now, input.tz),
    question: input.message,
    answer,
    searches: log.searches,
    sources: sources.list(),
    metrics,
  });
  yield { type: 'done', turnId, metrics, sources: sources.list() };
}
