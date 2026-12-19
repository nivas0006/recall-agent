/** Test doubles: a model that follows a script, and a search engine with canned results. */
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { SearchProvider, SearchResult } from '../src/search.ts';
import type { SearchRecord } from '../src/types.ts';

/** The chunk type the mock model streams, taken from the mock's own signature. */
type Chunk = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;

export type ScriptStep = { search: { query: string; since?: string }[] } | { text: string };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A model that plays `script` one step per call: either a web_search call or final text. */
export function scriptedModel(script: ScriptStep[]) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = script[Math.min(call, script.length - 1)]!;
      call += 1;
      const chunks: Chunk[] =
        'search' in step
          ? [
              { type: 'tool-call', toolCallId: `call-${call}`, toolName: 'web_search', input: JSON.stringify({ queries: step.search }) },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
            ]
          : [
              { type: 'text-start', id: 't' },
              // Two chunks, to prove streaming is passed through piece by piece.
              { type: 'text-delta', id: 't', delta: step.text.slice(0, 5) },
              { type: 'text-delta', id: 't', delta: step.text.slice(5) },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
            ];
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
}

/** A search engine that returns `pages[query]`, and throws for queries listed in `failing`. */
export function fakeSearch(pages: Record<string, SearchResult[]>, failing: string[] = []): SearchProvider & { calls: SearchRecord[] } {
  const calls: SearchRecord[] = [];
  return {
    calls,
    async search(q) {
      calls.push(q);
      if (failing.includes(q.query)) throw new Error('search engine unavailable');
      return pages[q.query] ?? [];
    },
  };
}

/** Collect every event of a turn. */
export async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

/** An instant from a local wall-clock time in India (UTC+05:30, no daylight saving). */
export const ist = (iso: string) => Date.parse(`${iso}+05:30`);
export const IST = 'Asia/Kolkata';
