// The transcript as tappable pieces for the confirm screen. A piece is one space-separated phrase,
// with the space that follows it, so the pieces always join back to the transcript exactly.
//
// This is deliberately not word segmentation by a model or by Intl.Segmenter. Scribe already puts
// spaces between Burmese phrases (on the ten test clips the median run between spaces is 4 to 9
// syllables), and ICU's Burmese word breaker splits almost every syllable. Splitting on spaces keeps
// the units the speaker would call a word, costs nothing and cannot alter the text.

// Between Burmese and Latin letters or digits ("laptopနဲ့", "500ကျပ်"), but never before the Burmese
// punctuation marks ၊ ။, which belong to the word they end.
const SCRIPT_CHANGE = /(?<=\p{Script=Myanmar})(?=[\p{Script=Latin}0-9])|(?<=[\p{Script=Latin}0-9])(?=\p{Script=Myanmar})(?![၊။])/u;

/** Splits a transcript into pieces that join back to it, in NFC. Whitespace stays with the piece before it. */
export function segmentTranscript(text: string): string[] {
  const nfc = text.normalize("NFC");
  const lead = nfc.slice(0, nfc.length - nfc.trimStart().length);
  const phrases = nfc.slice(lead.length).match(/\S+\s*/gu) ?? [];
  const pieces = phrases.flatMap((phrase) => phrase.split(SCRIPT_CHANGE));
  if (pieces.length > 0) pieces[0] = lead + pieces[0];
  return pieces;
}

/** The contract for `segments`: non-empty pieces that, joined, are exactly the transcript. */
export function isExactPartition(text: string, segments: readonly string[]): boolean {
  return segments.every((piece) => piece.length > 0) && segments.join("") === text;
}

export interface SegmentEdit {
  segments: string[];
  /** The exact heard-to-meant pair for the corrections table; `after` is empty when the piece was removed. */
  correction: { index: number; before: string; after: string };
}

/** One tap-to-fix: replaces the words of piece `index`, keeping the spacing around them. */
export function editSegment(segments: readonly string[], index: number, replacement: string): SegmentEdit {
  const current = segments[index];
  if (current === undefined) throw new RangeError(`there is no segment ${index}`);
  const before = current.trim();
  if (before === "") throw new RangeError(`segment ${index} holds only whitespace`);
  const after = replacement.normalize("NFC").trim();
  const lead = current.slice(0, current.length - current.trimStart().length);
  const trail = current.slice(current.trimEnd().length);
  const next = [...segments];
  if (after === "") next.splice(index, 1);
  else next[index] = lead + after + trail;
  return { segments: next, correction: { index, before, after } };
}
