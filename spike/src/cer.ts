// Character error rate (CER): how many characters must be changed to turn a transcript into the
// reference, divided by the reference length. Burmese has no spaces between words, so word error
// rate doesn't fit; characters do. Spacing, punctuation, invisible characters and digit style are
// removed first, so only real differences in what was said count as errors.

const ZERO_WIDTH = /[​-‍⁠﻿]/gu;
const SPACE_OR_PUNCTUATION = /[\s\p{P}\p{S}]/u;
const MYANMAR_DIGIT_ZERO = 0x1040;
const MYANMAR_DIGIT_NINE = 0x1049;

export function normalizeForScoring(text: string): string[] {
  return [...text.normalize("NFC").replace(ZERO_WIDTH, "")]
    .filter((ch) => !SPACE_OR_PUNCTUATION.test(ch))
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      // ၉၀၀၀ and 9000 are the same number; the reference shouldn't depend on which was typed.
      if (cp >= MYANMAR_DIGIT_ZERO && cp <= MYANMAR_DIGIT_NINE) return String(cp - MYANMAR_DIGIT_ZERO);
      return ch.toLowerCase();
    });
}

// Levenshtein distance over characters, keeping only one row in memory.
export function editDistance(a: readonly string[], b: readonly string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

export interface CharErrorRate {
  errors: number;
  referenceLength: number;
  /** errors / referenceLength; 0 is perfect. Can exceed 1 when the transcript adds a lot. */
  rate: number;
}

export function characterErrorRate(transcript: string, reference: string): CharErrorRate {
  const ref = normalizeForScoring(reference);
  const hyp = normalizeForScoring(transcript);
  const errors = editDistance(hyp, ref);
  const rate = ref.length === 0 ? (hyp.length === 0 ? 0 : 1) : errors / ref.length;
  return { errors, referenceLength: ref.length, rate };
}
