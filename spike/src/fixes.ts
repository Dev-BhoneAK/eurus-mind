// The user's fixes are the differences between the draft and their answer key. checkText scores
// any later text against them: which fixes it made exactly, and where it went wrong in text the
// draft already had right. Like cer.ts, it ignores spacing, punctuation, invisible characters and
// digit style.

const ZERO_WIDTH = /[​-‍⁠﻿]/u;
const SPACE_OR_PUNCTUATION = /[\s\p{P}\p{S}]/u;
const MYANMAR_DIGIT_ZERO = 0x1040;
const MYANMAR_DIGIT_NINE = 0x1049;

/** A text as cer.ts scores it, with each scored character's place in the NFC text. */
export interface Scored {
  nfc: string;
  chars: string[];
  start: number[];
  end: number[];
}

export function scored(text: string): Scored {
  const nfc = text.normalize("NFC");
  const result: Scored = { nfc, chars: [], start: [], end: [] };
  let at = 0;
  for (const ch of nfc) {
    const from = at;
    at += ch.length;
    if (ZERO_WIDTH.test(ch) || SPACE_OR_PUNCTUATION.test(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    result.chars.push(cp >= MYANMAR_DIGIT_ZERO && cp <= MYANMAR_DIGIT_NINE ? String(cp - MYANMAR_DIGIT_ZERO) : ch.toLowerCase());
    result.start.push(from);
    result.end.push(at);
  }
  return result;
}

/** The scored characters that start inside NFC range [a, b). */
export function scoredRange(s: Scored, a: number, b: number): [number, number] {
  let i = 0;
  while (i < s.chars.length && (s.start[i] ?? 0) < a) i++;
  let j = i;
  while (j < s.chars.length && (s.start[j] ?? 0) < b) j++;
  return [i, j];
}

/** Where scored characters [a, b) sit in the NFC text; an empty range sits after character a - 1. */
export function rawRange(s: Scored, a: number, b: number): [number, number] {
  const n = s.chars.length;
  const lo = Math.min(Math.max(a, 0), n);
  const hi = Math.min(Math.max(b, lo), n);
  if (hi > lo) return [s.start[lo] ?? 0, s.end[hi - 1] ?? s.nfc.length];
  const at = lo > 0 ? (s.end[lo - 1] ?? 0) : 0;
  return [at, at];
}

/** "=" same, "s" substituted, "d" only in the first text, "i" only in the second. */
export type Op = "=" | "s" | "d" | "i";

// Levenshtein alignment with the path kept, so each difference can be placed.
export function align(a: readonly string[], b: readonly string[]): Op[] {
  const w = b.length + 1;
  const dp = new Uint32Array((a.length + 1) * w);
  const at = (i: number, j: number): number => dp[i * w + j] ?? 0;
  const diagonal = (i: number, j: number): number => at(i - 1, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1);
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  for (let i = 1; i <= a.length; i++) {
    dp[i * w] = i;
    for (let j = 1; j <= b.length; j++) dp[i * w + j] = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, diagonal(i, j));
  }
  const ops: Op[] = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && at(i, j) === diagonal(i, j)) {
      ops.push(a[i - 1] === b[j - 1] ? "=" : "s");
      i--;
      j--;
    } else if (i > 0 && at(i, j) === at(i - 1, j) + 1) {
      ops.push("d");
      i--;
    } else {
      ops.push("i");
      j--;
    }
  }
  return ops.reverse();
}

export interface Fix {
  /** Scored-character ranges [d0, d1) in the draft and [k0, k1) in the answer key. */
  d0: number;
  d1: number;
  k0: number;
  k1: number;
  /** Characters changed. */
  cost: number;
  /** English letters on either side. */
  english: boolean;
}

export interface FixSet {
  draft: Scored;
  key: Scored;
  fixes: Fix[];
  /** For each scored draft position 0..n, the answer-key position the alignment reaches with it. */
  keyAt: number[];
}

function keyPositions(ops: readonly Op[], n: number): number[] {
  const keyAt = new Array<number>(n + 1).fill(-1);
  keyAt[0] = 0;
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === "i") {
      j++;
      continue;
    }
    i++;
    if (op !== "d") j++;
    if (keyAt[i] === -1) keyAt[i] = j;
  }
  return keyAt;
}

/** Changes at most this many characters apart are one fix: a corrected Burmese word often keeps a few of its letters. */
export const MERGE_GAP = 2;

export function findFixes(draft: string, key: string): FixSet {
  const d = scored(draft);
  const k = scored(key);
  const ops = align(d.chars, k.chars);
  const fixes: Fix[] = [];
  let i = 0;
  let j = 0;
  let gap = 0;
  let current: Fix | undefined;
  for (const op of ops) {
    if (op === "=") {
      i++;
      j++;
      gap++;
      continue;
    }
    if (!current || gap > MERGE_GAP) {
      if (current) fixes.push(current);
      current = { d0: i, d1: i, k0: j, k1: j, cost: 0, english: false };
    }
    gap = 0;
    if (op !== "i") i++;
    if (op !== "d") j++;
    current.d1 = i;
    current.k1 = j;
    current.cost++;
  }
  if (current) fixes.push(current);
  const latin = (s: Scored, a: number, b: number): boolean => /[A-Za-z]/.test(s.nfc.slice(...rawRange(s, a, b)));
  for (const fix of fixes) fix.english = latin(d, fix.d0, fix.d1) || latin(k, fix.k0, fix.k1);
  return { draft: d, key: k, fixes, keyAt: keyPositions(ops, d.chars.length) };
}

export interface ErrorSpot {
  /** NFC ranges of the spot in the answer key and in the checked text. */
  key: [number, number];
  text: [number, number];
}

export interface TextCheck {
  /** The checked text, NFC, which `newErrors` ranges point into. */
  text: string;
  /** Edit distance to the key, counted as cer.ts counts it. */
  errors: number;
  /** Per fix: the text matches the key there exactly, the character either side included. */
  fixed: boolean[];
  /** Places the text is wrong where the draft was already right. */
  newErrors: ErrorSpot[];
}

/** Wrong characters at most this far apart are one spot. */
const SPOT_GAP = 3;

export function checkText(set: FixSet, text: string): TextCheck {
  const t = scored(text);
  const m = set.key.chars.length;
  const ok = new Array<boolean>(m).fill(false);
  const extra = new Array<number>(m + 1).fill(0);
  const textAt = new Array<number>(m + 1).fill(0);
  let i = 0;
  let j = 0;
  let errors = 0;
  for (const op of align(t.chars, set.key.chars)) {
    if (op !== "=") errors++;
    if (op === "d") {
      extra[j] = (extra[j] ?? 0) + 1;
      i++;
      continue;
    }
    if (op === "=") ok[j] = true;
    if (op === "s" || op === "=") i++;
    j++;
    textAt[j] = i;
  }

  const covered = new Array<boolean>(m).fill(false);
  const gapCovered = new Array<boolean>(m + 1).fill(false);
  const fixed = set.fixes.map((f) => {
    let exact = true;
    for (let k = Math.max(0, f.k0 - 1); k < Math.min(m, f.k1 + 1); k++) {
      covered[k] = true;
      if (!ok[k]) exact = false;
    }
    for (let g = f.k0; g <= f.k1; g++) {
      gapCovered[g] = true;
      if ((extra[g] ?? 0) > 0) exact = false;
    }
    return exact;
  });

  const wrong: number[] = [];
  for (let k = 0; k <= m; k++) {
    if ((k < m && !ok[k] && !covered[k]) || ((extra[k] ?? 0) > 0 && !gapCovered[k])) wrong.push(k);
  }
  const spots: Array<[number, number]> = [];
  for (const k of wrong) {
    const last = spots.at(-1);
    if (last && k - (last[1] - 1) <= SPOT_GAP) last[1] = k + 1;
    else spots.push([k, k + 1]);
  }
  const newErrors = spots.map(([a, b]) => ({
    key: rawRange(set.key, a, b),
    text: rawRange(t, textAt[a] ?? 0, textAt[Math.min(b, m)] ?? t.chars.length),
  }));
  return { text: t.nfc, errors, fixed, newErrors };
}
