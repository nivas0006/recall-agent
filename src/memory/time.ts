/**
 * Turns the time words in a message ("last Tuesday", "3 November", "last week")
 * into calendar-day ranges, in the user's timezone.
 *
 * This is plain code, not a model call, for two reasons:
 *   1. Models are unreliable at date arithmetic. Code is right every time.
 *   2. It costs under a millisecond, so memory adds no latency.
 *
 * It is biased to the past on purpose: these phrases are used to look things
 * up in memory, and memory only holds the past.
 *
 * Calendar dates are 'YYYY-MM-DD' strings. All arithmetic is done on those
 * (via UTC), so daylight-saving changes cannot shift a day.
 */

export interface DayRange {
  from: string; // YYYY-MM-DD, inclusive
  to: string; // YYYY-MM-DD, inclusive
  label: string; // e.g. "Tue 3 Nov 2026"
}

export interface TimeRef {
  /** The user's own words, e.g. "last Tuesday". */
  phrase: string;
  /** Possible meanings, most likely first. Usually one. */
  ranges: DayRange[];
}

// ---------- calendar helpers ----------

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar date at instant `ms`, as seen in timezone `tz`. */
export function localDate(ms: number, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** The clock time at instant `ms` in `tz`, e.g. "14:02". */
export function localTime(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

function toUtc(date: string): Date {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return toUtc(date).getUTCDay();
}

/** "Tue 3 Nov 2026" */
export function formatDay(date: string): string {
  const d = toUtc(date);
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function makeDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  // Reject overflow such as 31 February.
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return fromUtc(d);
}

function day(date: string): DayRange {
  return { from: date, to: date, label: formatDay(date) };
}

function span(from: string, to: string): DayRange {
  return from === to ? day(from) : { from, to, label: `${formatDay(from)} – ${formatDay(to)}` };
}

function monthSpan(year: number, month: number): DayRange {
  const from = makeDate(year, month, 1)!;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return span(from, makeDate(year, month, lastDay)!);
}

// ---------- vocabulary ----------

const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

/** 1–12, or 0 if the word should not count as a month. */
function monthNumber(word: string): number {
  // Lowercase "may" is almost always the verb ("this may be"), so only "May" counts.
  if (word === 'may') return 0;
  return MONTH_NAMES.findIndex((m) => word.toLowerCase().startsWith(m.toLowerCase())) + 1;
}

// "sat" and "sun" are left out as abbreviations: they are ordinary words.
const WEEKDAY =
  'monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thurs?|thu|fri';

function weekdayNumber(word: string): number {
  return DAY_NAMES.findIndex((d) => word.toLowerCase().startsWith(d.toLowerCase()));
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const NUM = `\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')}`;

function toNumber(word: string): number {
  return NUMBER_WORDS[word.toLowerCase()] ?? Number(word);
}

// ---------- rules ----------

type Rule = {
  re: RegExp;
  /** Returns the possible day ranges, or null if the match is not a usable date. */
  resolve: (m: RegExpExecArray, today: string) => DayRange[] | null;
};

/** For a day and month with no year: the most recent one that is not in the future. */
function mostRecent(month: number, dayOfMonth: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year - 1]) {
    const d = makeDate(y, month, dayOfMonth);
    if (d && d <= today) return d;
  }
  return null;
}

const mondayOf = (date: string) => addDays(date, -((weekday(date) + 6) % 7));

// Order matters: specific rules run first and their text is blanked out,
// so "3 November" is not matched again by the "in November" rule.
const RULES: Rule[] = [
  // 2026-11-03
  {
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    resolve: (m) => {
      const d = makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
      return d ? [day(d)] : null;
    },
  },
  // 3 November, 3rd of Nov 2026
  {
    re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+(${MONTH})\\b\\.?(?:,?\\s+(\\d{4}))?`, 'gi'),
    resolve: (m, today) => {
      const month = monthNumber(m[2]!);
      if (!month) return null;
      const d = m[3] ? makeDate(Number(m[3]), month, Number(m[1])) : mostRecent(month, Number(m[1]), today);
      return d ? [day(d)] : null;
    },
  },
  // November 3, Nov 3rd, 2026
  {
    re: new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, 'gi'),
    resolve: (m, today) => {
      const month = monthNumber(m[1]!);
      if (!month) return null;
      const d = m[3] ? makeDate(Number(m[3]), month, Number(m[2])) : mostRecent(month, Number(m[2]), today);
      return d ? [day(d)] : null;
    },
  },
  { re: /\bday before yesterday\b/gi, resolve: (_m, today) => [day(addDays(today, -2))] },
  { re: /\b(?:yesterday|last night)\b/gi, resolve: (_m, today) => [day(addDays(today, -1))] },
  // Bare "today" is deliberately not a rule: in "is that still correct today?"
  // it means "now", not "look up today's conversations".
  { re: /\b(?:earlier today|this morning|this afternoon)\b/gi, resolve: (_m, today) => [day(today)] },
  // a couple of days ago, a few days ago
  { re: /\ba couple of days (?:ago|back)\b/gi, resolve: (_m, today) => [span(addDays(today, -3), addDays(today, -2))] },
  { re: /\ba few days (?:ago|back)\b/gi, resolve: (_m, today) => [span(addDays(today, -5), addDays(today, -2))] },
  // 3 days ago, two weeks ago, a month ago
  {
    re: new RegExp(`\\b(${NUM})\\s+(day|week|month)s?\\s+(?:ago|back)\\b`, 'gi'),
    resolve: (m, today) => {
      const n = toNumber(m[1]!);
      const unit = m[2]!.toLowerCase();
      if (unit === 'day') return [day(addDays(today, -n))];
      if (unit === 'week') {
        // "Two weeks ago" is rarely exact, so allow two days either side.
        const centre = addDays(today, -7 * n);
        return [span(addDays(centre, -2), addDays(centre, 2))];
      }
      const t = toUtc(today);
      const then = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - n, 1));
      return [monthSpan(then.getUTCFullYear(), then.getUTCMonth() + 1)];
    },
  },
  // last 7 days, past 3 days
  {
    re: new RegExp(`\\b(?:last|past)\\s+(${NUM})\\s+days\\b`, 'gi'),
    resolve: (m, today) => [span(addDays(today, -toNumber(m[1]!)), today)],
  },
  { re: /\blast week\b/gi, resolve: (_m, today) => [span(addDays(mondayOf(today), -7), addDays(mondayOf(today), -1))] },
  { re: /\b(?:earlier this week|this week|past week)\b/gi, resolve: (_m, today) => [span(mondayOf(today), today)] },
  {
    re: /\b(?:last weekend|over the weekend|this weekend)\b/gi,
    resolve: (_m, today) => {
      // The most recent Saturday that has already started.
      const back = (weekday(today) + 1) % 7; // Sat -> 0, Sun -> 1, Mon -> 2 …
      const sat = addDays(today, -back);
      return [span(sat, addDays(sat, 1))];
    },
  },
  {
    re: /\blast month\b/gi,
    resolve: (_m, today) => {
      const t = toUtc(today);
      const prev = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1));
      return [monthSpan(prev.getUTCFullYear(), prev.getUTCMonth() + 1)];
    },
  },
  { re: /\bthis month\b/gi, resolve: (_m, today) => [span(`${today.slice(0, 8)}01`, today)] },
  // Monday, on Monday, last Tuesday. "next Friday" is the future, so it is skipped.
  {
    re: new RegExp(`(?<!next\\s)(?<!coming\\s)\\b(?:(last|this past|past|this|on)\\s+)?(${WEEKDAY})\\b`, 'gi'),
    resolve: (m, today) => {
      const target = weekdayNumber(m[2]!);
      // Days back to the most recent such weekday strictly before today (1..7).
      const back = (weekday(today) - target + 7) % 7 || 7;
      const recent = addDays(today, -back);
      const ranges = [day(recent)];
      // "Last Tuesday" said on a Thursday is ambiguous: two days ago, or the
      // Tuesday of last week? Offer both and let what is stored decide.
      const daysSinceMonday = (weekday(today) + 6) % 7;
      const inThisWeek = back <= daysSinceMonday;
      if (m[1]?.toLowerCase() === 'last' && inThisWeek) ranges.push(day(addDays(recent, -7)));
      return ranges;
    },
  },
  // in October, last March. A lead-in word is required because "may" and
  // "march" are also ordinary words.
  {
    re: new RegExp(`\\b(?:in|during|back in|last|this|early|late|mid)[\\s-]+(${MONTH})\\b(?:\\s+(\\d{4}))?`, 'gi'),
    resolve: (m, today) => {
      const month = monthNumber(m[1]!);
      if (!month) return null;
      let year = m[2] ? Number(m[2]) : Number(today.slice(0, 4));
      if (!m[2] && monthSpan(year, month).from > today) year -= 1;
      return [monthSpan(year, month)];
    },
  },
];

// ---------- the resolver ----------

/**
 * Find every time reference in `text`. `now` is epoch ms; `tz` is an IANA zone.
 * Ranges that lie in the future are dropped; ranges that run past today are
 * cut off at today.
 */
export function resolveTimeRefs(text: string, now: number, tz: string): TimeRef[] {
  const today = localDate(now, tz);
  const found: { index: number; ref: TimeRef }[] = [];
  let remaining = text;

  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(remaining)) !== null) {
      const ranges = (rule.resolve(m, today) ?? [])
        .filter((r) => r.from <= today)
        .map((r) => (r.to > today ? span(r.from, today) : r));
      if (ranges.length > 0) {
        found.push({ index: m.index, ref: { phrase: m[0].trim(), ranges } });
        // Blank the match (same length, so later indexes stay valid).
        remaining = remaining.slice(0, m.index) + ' '.repeat(m[0].length) + remaining.slice(m.index + m[0].length);
      }
    }
  }

  return found.sort((a, b) => a.index - b.index).map((f) => f.ref);
}
