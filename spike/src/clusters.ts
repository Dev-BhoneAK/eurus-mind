// Burmese-safe pieces of text for display. Unicode starts a new grapheme cluster at ါ ာ း and a
// few other Myanmar signs, and a highlight that splits one from its consonant makes the browser
// draw a dotted circle. These helpers keep signs, stacked consonants and syllables whole.

const segmenter = new Intl.Segmenter("my", { granularity: "grapheme" });
const MYANMAR_SIGN_FIRST = /^[ါ-ှၖ-ၙၞ-ၠၢ-ၤၧ-ၭၱ-ၴႂ-ႍႏႚ-ႝ]/u;
const VIRAMA = "္";
const ASAT = "်";

export function clustersOf(text: string): string[] {
  const clusters: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    const last = clusters.at(-1);
    if (last !== undefined && (last.endsWith(VIRAMA) || MYANMAR_SIGN_FIRST.test(segment))) clusters[clusters.length - 1] = last + segment;
    else clusters.push(segment);
  }
  return clusters;
}

function clusterSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let at = 0;
  for (const cluster of clustersOf(text)) {
    spans.push([at, at + cluster.length]);
    at += cluster.length;
  }
  return spans;
}

// A cluster carrying the asat is the final consonant of the syllable before it (ဆ + င့် in ဆင့်).
function isFinal(text: string, span: [number, number] | undefined): boolean {
  return span !== undefined && text.slice(span[0], span[1]).includes(ASAT);
}

/** Widen [a, b) to whole syllables. An empty range stays as it is. */
export function snapToSyllables(text: string, a: number, b: number): [number, number] {
  const spans = clusterSpans(text);
  let i = spans.findIndex(([, end]) => end > a);
  let j = spans.findLastIndex(([start]) => start < b);
  if (a >= b || i === -1 || j < i) return [a, b];
  while (i > 0 && isFinal(text, spans[i])) i--;
  while (j + 1 < spans.length && isFinal(text, spans[j + 1])) j++;
  return [spans[i]?.[0] ?? a, spans[j]?.[1] ?? b];
}

/** Widen [a, b) to the nearest space on each side, at most `max` characters, then to whole syllables. */
export function widenToSpaces(text: string, a: number, b: number, max = 20): [number, number] {
  let start = a;
  let end = b;
  while (start > 0 && a - start < max && !/\s/u.test(text[start - 1] ?? " ")) start--;
  while (end < text.length && end - b < max && !/\s/u.test(text[end] ?? " ")) end++;
  return snapToSyllables(text, start, end);
}

/** Widen [a, b) by `count` clusters on each side, without crossing a line break, then to whole syllables. */
export function withContext(text: string, a: number, b: number, count: number): [number, number] {
  const spans = clusterSpans(text);
  let i = spans.findIndex(([, end]) => end > a);
  if (i === -1) i = spans.length;
  let j = spans.findLastIndex(([start]) => start < b);
  if (j < i) j = i - 1;
  for (let n = 0; n < count && i > 0 && !text.slice(...(spans[i - 1] ?? [0, 0])).includes("\n"); n++) i--;
  for (let n = 0; n < count && j + 1 < spans.length && !text.slice(...(spans[j + 1] ?? [0, 0])).includes("\n"); n++) j++;
  const start = spans[i]?.[0] ?? a;
  const end = spans[j]?.[1] ?? b;
  return snapToSyllables(text, Math.min(start, a), Math.max(end, b));
}
