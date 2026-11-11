// Where a corrector's quote ("from") sits in the draft. A model copying Burmese often drops a
// space or slips a letter, and the whole edit is then lost. Besides an exact match, the tolerant
// search accepts a near match, but only a close one that points to a single place.

export interface QuoteSpan {
  start: number;
  end: number;
  /** False when the draft's text there differs slightly from the quote. */
  exact: boolean;
}

export type QuoteMiss = "not found" | "appears more than once";

/** At most one slipped character in ten, so a quote under ten characters must match exactly, spacing aside. */
export const QUOTE_SLIP_RATE = 0.1;

const ZERO_WIDTH = /[​-‍⁠﻿]/u;
const SPACE = /\s/u;

interface Loose {
  chars: string[];
  start: number[];
  end: number[];
}

// The text without zero-width characters and with each run of whitespace as one space, keeping
// where in the text each character came from.
function loosen(text: string): Loose {
  const loose: Loose = { chars: [], start: [], end: [] };
  let at = 0;
  for (const ch of text) {
    const from = at;
    at += ch.length;
    if (ZERO_WIDTH.test(ch)) continue;
    const char = SPACE.test(ch) ? " " : ch;
    if (char === " " && loose.chars.at(-1) === " ") {
      loose.end[loose.end.length - 1] = at;
      continue;
    }
    loose.chars.push(char);
    loose.start.push(from);
    loose.end.push(at);
  }
  return loose;
}

function trimSpaces(chars: readonly string[]): string[] {
  let a = 0;
  let b = chars.length;
  while (a < b && chars[a] === " ") a++;
  while (b > a && chars[b - 1] === " ") b--;
  return chars.slice(a, b);
}

// The closest place for `quote` in `text`: the whole quote, against any stretch of the text
// (edit distance with a free start and end in the text).
function closest(text: readonly string[], quote: readonly string[], budget: number): { start: number; end: number } | QuoteMiss {
  const m = quote.length;
  const n = text.length;
  const w = n + 1;
  const dp = new Uint32Array((m + 1) * w);
  const at = (i: number, j: number): number => dp[i * w + j] ?? 0;
  const step = (i: number, j: number): number => at(i - 1, j - 1) + (quote[i - 1] === text[j - 1] ? 0 : 1);
  for (let i = 1; i <= m; i++) {
    dp[i * w] = i;
    for (let j = 1; j <= n; j++) dp[i * w + j] = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, step(i, j));
  }
  let best = -1;
  for (let j = 1; j <= n; j++) {
    if (at(m, j) <= budget && (best === -1 || at(m, j) < at(m, best))) best = j;
  }
  if (best === -1) return "not found";
  // Any other good end must be the same place, give or take the quote's length; else it's ambiguous.
  for (let j = 1; j <= n; j++) if (at(m, j) <= budget && Math.abs(j - best) > m) return "appears more than once";
  let i = m;
  let j = best;
  while (i > 0) {
    if (j > 0 && at(i, j) === step(i, j)) {
      i--;
      j--;
    } else if (at(i, j) === at(i - 1, j) + 1) i--;
    else j--;
  }
  return j < best ? { start: j, end: best } : "not found";
}

export function findQuote(draft: string, quote: string, tolerant: boolean): QuoteSpan | QuoteMiss {
  if (quote.trim() === "") return "not found";
  const first = draft.indexOf(quote);
  if (first !== -1) {
    const once = draft.indexOf(quote, first + 1) === -1;
    return once ? { start: first, end: first + quote.length, exact: true } : "appears more than once";
  }
  if (!tolerant) return "not found";
  const text = loosen(draft);
  const wanted = trimSpaces(loosen(quote).chars);
  const found = closest(text.chars, wanted, Math.floor(wanted.length * QUOTE_SLIP_RATE));
  if (typeof found === "string") return found;
  let { start, end } = found;
  while (start < end && text.chars[start] === " ") start++;
  while (end > start && text.chars[end - 1] === " ") end--;
  const rawStart = text.start[start];
  const rawEnd = text.end[end - 1];
  if (start === end || rawStart === undefined || rawEnd === undefined) return "not found";
  return { start: rawStart, end: rawEnd, exact: false };
}
