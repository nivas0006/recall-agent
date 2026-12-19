/**
 * Recall: given a new message, decide which past exchanges the model should see.
 *
 * The agent has exactly one tool (web search), so memory cannot be something
 * the model asks for. It has to be in front of the model before it starts.
 * This runs on every turn, in code, in about a millisecond:
 *
 *   1. By date.  Time words in the message become day ranges; fetch those days.
 *   2. By topic. Keywords in the message are matched against all past exchanges.
 *   3. Misses.   If a date was named and nothing is stored for it, that is
 *                recorded too, so the model can say so instead of inventing.
 */
import type { Turn } from '../types.ts';
import type { MemoryStore } from './store.ts';
import { resolveTimeRefs, type DayRange, type TimeRef } from './time.ts';

export interface DayHit {
  phrase: string;
  range: DayRange;
  turns: Turn[];
}

export interface DayMiss {
  phrase: string;
  range: DayRange;
  /** Closest days that do have conversations, to offer instead. */
  nearest: { before: string | null; after: string | null };
}

export interface Recall {
  refs: TimeRef[];
  hits: DayHit[];
  misses: DayMiss[];
  /** Keyword matches from any date that the date lookup did not already find. */
  topic: Turn[];
  /** A short index of the latest conversations outside this chat. */
  recent: Turn[];
  /** The message's keywords, used to rank what was found. */
  terms: string[];
}

// Words that carry no topic. The second group is talk about the conversation
// itself ("what did I ask", "is it still correct"), which would match everything.
const STOPWORDS = new Set(
  `a about above after again all also am an and any are as at be because been before being below between both but by
   can could did do does doing down during each few for from further had has have having he her here hers him his how
   i if in into is it its just me more most my no nor not now of off on once only or other our ours out over own same
   she should so some such than that the their them then there these they this those through to too under until up us
   very was we were what when where which while who whom why will with would you your yours
   ago answer answered ask asked asking back change changed changes check correct day days discussed earlier last
   latest mentioned month months new question recall remember said say since still talk talked tell think today told
   update updated week weeks yesterday yet
   monday tuesday wednesday thursday friday saturday sunday
   january february march april june july august september october november december`.split(/\s+/),
);

/** The topic words of a message: lowercase, no stopwords, no duplicates. */
export function keywords(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*/g) ?? [];
  const cleaned = words
    .map((w) => w.replace(/[.-]+$/, ''))
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  return [...new Set(cleaned)].slice(0, 12);
}

/** How many of `terms` appear in a turn. Used to rank and to filter weak matches. */
export function overlap(terms: string[], turn: Turn): number {
  const text = `${turn.question} ${turn.answer}`.toLowerCase();
  return terms.filter((t) => text.includes(stem(t))).length;
}

/** A rough stem so "hosting" counts for "hosted" and "pricing" for "prices". */
function stem(word: string): string {
  const cut = word.replace(/(ing|ed|es|s)$/, '');
  return cut.length >= 3 ? cut : word;
}

export function recall(
  store: MemoryStore,
  input: { message: string; sessionId: string; now: number; tz: string; inContextIds?: Set<number> },
): Recall {
  const refs = resolveTimeRefs(input.message, input.now, input.tz);
  const terms = keywords(input.message);
  const alreadyVisible = input.inContextIds ?? new Set<number>();

  // 1. By date.
  const hits: DayHit[] = [];
  const misses: DayMiss[] = [];
  for (const ref of refs) {
    let foundAny = false;
    for (const range of ref.ranges) {
      const turns = store.turnsOnDays(range.from, range.to);
      if (turns.length > 0) {
        hits.push({ phrase: ref.phrase, range, turns });
        foundAny = true;
      }
    }
    // A reference misses only if none of its possible meanings has anything stored.
    const likeliest = ref.ranges[0];
    if (!foundAny && likeliest) {
      misses.push({ phrase: ref.phrase, range: likeliest, nearest: store.nearestDays(likeliest.from, likeliest.to) });
    }
  }

  // 2. By topic. Skip what the date lookup found and what is already in the live chat.
  const seen = new Set<number>([...alreadyVisible, ...hits.flatMap((h) => h.turns.map((t) => t.id))]);
  const needed = Math.min(2, terms.length); // one shared word is not a topic match
  const topic = store
    .searchTopic(terms)
    .filter((t) => !seen.has(t.id) && overlap(terms, t) >= needed)
    .slice(0, 3);

  return { refs, hits, misses, topic, recent: store.recentTurns(input.sessionId, 8), terms };
}
