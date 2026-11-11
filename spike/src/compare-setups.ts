import type { InstructionsVersion } from "./correction.ts";
import type { DropReason, Edit, EditPolicy } from "./edits.ts";
import type { FixSet, TextCheck } from "./fixes.ts";

// What `npm run compare` compares: the correction pipeline before (A) and after the fixes (B),
// with a word list for Gemini (C) and for ElevenLabs as well (D).

export const SETUPS = ["A", "B", "C", "D"] as const;
export type Setup = (typeof SETUPS)[number];

export interface SetupConfig {
  name: string;
  about: string;
  instructions: InstructionsVersion;
  policy: Omit<EditPolicy, "listened">;
  wordListToGemini: boolean;
  wordListToScribe: boolean;
}

export const SETUP_CONFIG: Record<Setup, SetupConfig> = {
  A: {
    name: "A · before",
    about: "The first pipeline: prompt v1, no change to English letters allowed, quotes must match the draft exactly.",
    instructions: 1,
    policy: { strictEnglish: true, exactQuotes: true },
    wordListToGemini: false,
    wordListToScribe: false,
  },
  B: {
    name: "B · fixes",
    about: "Prompt v2 (spoken English in English letters; quote the draft as written). Heard English may be added or swapped, never removed. Quotes match after Unicode normalisation, near matches allowed.",
    instructions: 2,
    policy: {},
    wordListToGemini: false,
    wordListToScribe: false,
  },
  C: {
    name: "C · B + word list",
    about: "B, with the word list given to Gemini.",
    instructions: 2,
    policy: {},
    wordListToGemini: true,
    wordListToScribe: false,
  },
  D: {
    name: "D · C + keyterms",
    about: "C, with the same word list also given to ElevenLabs as keyterms, so the draft itself changes.",
    instructions: 2,
    policy: {},
    wordListToGemini: true,
    wordListToScribe: true,
  },
};

export interface RunResult {
  setup: Setup;
  clip: string;
  run: number;
  /** The Gemini step only. */
  ms: number;
  error?: string;
  edits?: Edit[];
  accepted?: number;
  nearMatches?: number;
  dropped?: Partial<Record<DropReason, number>>;
  check?: TextCheck;
  /** Decoy words that ended up in the text. */
  decoys?: string[];
}

export interface ScribeDraft {
  text: string;
  check: TextCheck;
  decoys: string[];
  ms?: number;
}

export interface ClipBase {
  clip: string;
  key: string;
  set: FixSet;
  /** The ElevenLabs draft the answer key was made from. */
  draft: ScribeDraft;
  /** ElevenLabs again, with the word list as keyterms (setup D). */
  keytermDraft?: ScribeDraft | { error: string };
}

export interface Comparison {
  model: string;
  runs: number;
  setups: Setup[];
  wordList: string[];
  decoys: string[];
  clips: ClipBase[];
  results: RunResult[];
}

/** Decoy words found in a text: with the word list in play, a decoy there was made up. */
export function decoysIn(text: string, decoys: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return decoys.filter((d) => lower.includes(d.toLowerCase()));
}
