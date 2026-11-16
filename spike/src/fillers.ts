// A deterministic cleaner for the fast path (no Gemini call): removes the loud, unambiguous
// discourse fillers and immediate word repeats a verbatim transcript carries. Conservative on
// purpose — a kept filler is a minor annoyance, a deleted real word is not recoverable by the
// user. Measured on all ten answer keys (decision record 0001, follow-up 2026-11-17): total edit
// distance against the keys fell on every clip, never rose, after every removal was audited by
// hand. It solves only part of "clean text" — most of a verbatim draft's extra length is
// alignment noise from misheard words, which only correction (not cleaning) can fix.

// Exact, standalone tokens only. Compounds that carry meaning, such as အဲ့ဒီ ("that") and
// အဲ့လိုမျိုး ("like that"), are deliberately excluded: stripping on a substring match would
// delete real words along with the filler.
const FILLER_TOKENS = new Set(["အဲ", "ဟို", "အမ်း"]);

export interface StripResult {
  text: string;
  removedFillers: number;
  removedRepeats: number;
}

/** Splits on whitespace, each piece carrying the whitespace that follows it, so the pieces always
 *  rejoin to the original text exactly (the same shape segments.ts produces). */
function splitKeepingSpace(text: string): string[] {
  const nfc = text.normalize("NFC");
  const pieces: string[] = nfc.match(/\S+\s*/gu) ?? [];
  const lead = /^\s+/u.exec(nfc)?.[0];
  if (lead) pieces.unshift(lead);
  return pieces;
}

/** Removes standalone filler tokens and collapses an immediate repeat of the same word. */
export function stripFillers(text: string): StripResult {
  const pieces = splitKeepingSpace(text);
  const kept: string[] = [];
  let removedFillers = 0;
  let removedRepeats = 0;
  let previousWord: string | undefined;
  for (const piece of pieces) {
    const word = piece.trim();
    if (word === "") {
      // A run of leading or extra whitespace: keep it, attached to the piece before it.
      const last = kept.length - 1;
      if (last < 0) kept.push(piece);
      else kept[last] += piece;
      continue;
    }
    if (FILLER_TOKENS.has(word)) {
      removedFillers++;
      // A filler between two mentions of a word is not the same as the word repeating itself;
      // only a repeat with nothing (not even a removed filler) between its copies is collapsed,
      // matching what was measured and audited.
      previousWord = undefined;
      continue;
    }
    if (word === previousWord) {
      removedRepeats++;
      continue;
    }
    kept.push(piece);
    previousWord = word;
  }
  return { text: kept.join(""), removedFillers, removedRepeats };
}
