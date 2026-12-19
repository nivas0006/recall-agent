/** One web page the agent read during a turn. `n` is the citation number. */
export interface Source {
  n: number;
  title: string;
  url: string;
  publishedDate: string | null;
}

/** One search the agent ran. `since` is a YYYY-MM-DD lower bound, if any. */
export interface SearchRecord {
  query: string;
  since: string | null;
}

/** Timings for one turn, in milliseconds. Shown in the UI and stored. */
export interface TurnMetrics {
  recallMs: number;
  firstTokenMs: number | null;
  searchMs: number;
  totalMs: number;
  searches: number;
  steps: number;
}

/** A stored exchange: one question, one answer, and when it happened. */
export interface Turn {
  id: number;
  sessionId: string;
  askedAt: number; // epoch ms, UTC
  tz: string; // IANA zone the user was in when they asked
  localDate: string; // YYYY-MM-DD on the user's calendar when they asked
  question: string;
  answer: string;
  searches: SearchRecord[];
  sources: Source[];
}

export type NewTurn = Omit<Turn, 'id'> & { metrics?: TurnMetrics };

/** Everything the agent tells the outside world while it works on a turn. */
export type AgentEvent =
  | { type: 'recall'; summary: string; dates: string[]; turns: number }
  | { type: 'search'; queries: SearchRecord[] }
  | { type: 'sources'; sources: Source[] }
  | { type: 'delta'; text: string }
  | { type: 'done'; turnId: number; metrics: TurnMetrics; sources: Source[] }
  | { type: 'error'; message: string };
