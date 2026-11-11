// A speaker's word list: names, places and English terms they use. The same cleaned list goes to
// ElevenLabs as keyterms and to the Gemini corrector as context.

/** Above 100 keyterms, ElevenLabs bills each request as at least 20 seconds. */
export const MAX_TERMS = 100;
/** ElevenLabs' limits for one keyterm. */
export const MAX_TERM_LENGTH = 50;
export const MAX_TERM_WORDS = 5;

// ElevenLabs rejects < > { } [ ] \ in keyterms; without < and > a term also can't close the
// <vocabulary> tag the corrector reads it in. Control characters have no place in a word.
const UNSUPPORTED = /[<>{}[\]\\\p{Cc}]/gu;

export function cleanTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of terms) {
    const term = raw.normalize("NFC").replace(UNSUPPORTED, " ").replace(/\s+/gu, " ").trim();
    if (term === "" || [...term].length > MAX_TERM_LENGTH || term.split(" ").length > MAX_TERM_WORDS) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(term);
    if (clean.length === MAX_TERMS) break;
  }
  return clean;
}

// One term per line; blank lines and lines starting with # are skipped.
export function parseTermList(text: string): string[] {
  return cleanTerms(text.split("\n").filter((line) => !line.trim().startsWith("#")));
}
