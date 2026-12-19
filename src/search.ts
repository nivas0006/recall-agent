/**
 * The agent's one tool: web search.
 *
 * Design choices:
 *   - One call takes several queries and runs them in parallel. Comparing five
 *     products costs one model round-trip, not five.
 *   - Each query may carry a `since` date, so "what changed since Monday?" can
 *     be asked of the search engine directly.
 *   - Every page gets a number the model cites as [n]. The numbers come from
 *     here, not from the model, so a citation always points at a real page.
 *   - A failed query is reported next to the ones that worked. The agent can
 *     then say what it could not check, instead of the whole turn failing.
 */
import { tool } from 'ai';
import { z } from 'zod';
import type { SearchRecord, Source } from './types.ts';

export interface SearchResult {
  title: string;
  url: string;
  content: string;
  publishedDate: string | null;
}

/** Anything that can run one web search. Tavily in production, a fake in tests. */
export interface SearchProvider {
  search(query: SearchRecord, signal?: AbortSignal): Promise<SearchResult[]>;
}

const RESULTS_PER_QUERY = 5;
const CONTENT_CHARS = 1200; // per page: enough for a price table, small enough to stay fast
const TIMEOUT_MS = 8000;

const TAVILY_ERRORS: Record<number, string> = {
  401: 'the Tavily API key is missing or invalid',
  429: 'Tavily rate limit reached',
  432: 'the Tavily plan has run out of credits',
  433: 'the Tavily pay-as-you-go limit was reached',
};

/** Tavily: returns page text with the results, so no second fetch step is needed. */
export function tavily(apiKey: string): SearchProvider {
  return {
    async search({ query, since }, signal) {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          query,
          search_depth: 'basic',
          max_results: RESULTS_PER_QUERY,
          include_published_date: true,
          ...(since ? { start_date: since } : {}),
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) throw new Error(TAVILY_ERRORS[res.status] ?? `Tavily returned HTTP ${res.status}`);
      const body = (await res.json()) as {
        results?: { title?: string; url?: string; content?: string; published_date?: string | null }[];
      };
      return (body.results ?? [])
        .filter((r) => r.url)
        .map((r) => ({
          title: r.title?.trim() || r.url!,
          url: r.url!,
          content: r.content ?? '',
          publishedDate: r.published_date ?? null,
        }));
    },
  };
}

/** Hands out citation numbers for one turn. The same URL always gets the same number. */
export class SourceRegistry {
  private byUrl = new Map<string, Source>();

  /** `next` is the first number to hand out. Continuing from earlier in the chat keeps [3] from ever meaning two pages. */
  constructor(private next = 1) {}

  add(r: SearchResult): Source {
    const existing = this.byUrl.get(r.url);
    if (existing) return existing;
    const source: Source = { n: this.next++, title: r.title, url: r.url, publishedDate: r.publishedDate };
    this.byUrl.set(r.url, source);
    return source;
  }

  list(): Source[] {
    return [...this.byUrl.values()];
  }
}

const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * Build the web_search tool for one turn. `log` collects what was searched and
 * how long it took, so the turn can be stored with its searches.
 */
export function createSearchTool(
  provider: SearchProvider,
  sources: SourceRegistry,
  log: { searches: SearchRecord[]; searchMs: number },
  signal?: AbortSignal,
) {
  return tool({
    description:
      'Search the web. Pass ALL the queries you need in one call; they run in parallel. ' +
      'Returns numbered results with page text. Cite them as [n].',
    inputSchema: z.object({
      queries: z
        .array(
          z.object({
            query: z.string().describe('A specific search query, like you would type into a search engine.'),
            since: z
              .string()
              .optional()
              .describe('Optional YYYY-MM-DD. Only return pages published after this date. Use it to find what changed after a date; omit it to find the current state.'),
          }),
        )
        .min(1)
        .max(6),
    }),
    execute: async ({ queries }) => {
      const started = performance.now();
      const wanted: SearchRecord[] = queries.map((q) => ({ query: q.query.trim(), since: isDate(q.since) ? q.since : null }));
      log.searches.push(...wanted);

      const settled = await Promise.allSettled(wanted.map((q) => provider.search(q, signal)));
      log.searchMs += performance.now() - started;

      const results: { n: number; query: string; title: string; url: string; published: string | null; content: string }[] = [];
      const failed: { query: string; error: string }[] = [];
      const shown = new Set<number>();
      settled.forEach((outcome, i) => {
        const query = wanted[i]!.query;
        if (outcome.status === 'rejected') {
          failed.push({ query, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
          return;
        }
        for (const r of outcome.value) {
          const source = sources.add(r);
          if (shown.has(source.n)) continue; // two queries found the same page
          shown.add(source.n);
          results.push({
            n: source.n,
            query,
            title: r.title,
            url: r.url,
            published: r.publishedDate ? r.publishedDate.slice(0, 10) : null,
            content: r.content.slice(0, CONTENT_CHARS),
          });
        }
      });
      return { results, failed };
    },
  });
}
