// Which writing systems a transcript uses. A Burmese recording that comes back mostly in another
// script (clip 8 came back as Korean) is a wrong-language failure, and this makes it visible
// without printing the text. The production server can use the same check to reject such output.

export interface ScriptMix {
  /** Letters and digits counted; spaces and punctuation are ignored. */
  chars: number;
  myanmar: number;
  latin: number;
  digits: number;
  other: number;
}

const MYANMAR = /[က-႟ꧠ-꧿ꩠ-ꩿ]/u;
const LATIN = /[A-Za-zÀ-ɏ]/u;
const DIGIT = /[0-9]/u;

export function scriptMix(text: string): ScriptMix {
  const counted = [...text].filter((ch) => !/[\s\p{P}\p{S}]/u.test(ch));
  const mix: ScriptMix = { chars: counted.length, myanmar: 0, latin: 0, digits: 0, other: 0 };
  for (const ch of counted) {
    if (MYANMAR.test(ch)) mix.myanmar++;
    else if (LATIN.test(ch)) mix.latin++;
    else if (DIGIT.test(ch)) mix.digits++;
    else mix.other++;
  }
  return mix;
}

export function describeMix(mix: ScriptMix): string {
  if (mix.chars === 0) return "no text";
  const pct = (n: number): string => `${Math.round((n / mix.chars) * 100)}%`;
  const parts = [`myanmar ${pct(mix.myanmar)}`, `latin ${pct(mix.latin)}`];
  if (mix.digits > 0) parts.push(`digits ${pct(mix.digits)}`);
  if (mix.other > 0) parts.push(`OTHER ${pct(mix.other)}`);
  return parts.join(" · ");
}
