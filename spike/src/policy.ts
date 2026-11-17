import { z } from "zod";

// The pipeline settings: one object says how a recording is processed, so that changing the flow
// (correct every recording, correct none, another model) is a change of data, never of code. The
// server stores it; the app never sees it. Field names are snake_case because this is the shape
// kept in the database, like the result contract in contract.ts.

// "off" never calls the corrector, "always" calls it for every recording, and "confidence_gated"
// calls it only when the speech model was unsure of too many words.
export const CORRECTION_MODES = ["off", "always", "confidence_gated"] as const;
export type CorrectionMode = (typeof CORRECTION_MODES)[number];

// The levels gemini-3.8-flash accepts. It rejects "minimal".
export const THINKING_LEVELS = ["low", "medium", "high"] as const;

// An exact model id only. A moving alias such as "-latest" would swap the model under a running
// app with no before/after on the answer keys.
const ModelId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  .refine((id) => !/latest/i.test(id));
const TimeoutMs = z.number().int().min(1_000).max(120_000);

// Strict on purpose: a misspelled key must be rejected, not ignored, or a typo would silently run
// the default while the row appears to say something else.
export const PipelinePolicySchema = z.strictObject({
  speech: z.strictObject({
    provider: z.enum(["elevenlabs"]),
    model: ModelId,
  }),
  cleanup: z.strictObject({
    strip_fillers: z.boolean(),
  }),
  correction: z.strictObject({
    mode: z.enum(CORRECTION_MODES),
    provider: z.enum(["gemini"]),
    model: ModelId,
    thinking: z.enum(THINKING_LEVELS),
    // These two numbers were measured on ElevenLabs word confidences. Another speech provider
    // scores words on its own scale, so they must be measured again before they are reused.
    gate: z.strictObject({
      /** A word counts as unsure when its log probability is below this. */
      low_logprob: z.number().min(-20).max(0),
      /** Correction is skipped when at most this share of the words is unsure. */
      max_low_share: z.number().min(0).max(1),
    }),
    /** After this long the uncorrected text is released: the wait is the user's, locked out of editing. */
    timeout_ms: TimeoutMs,
  }),
  filing: z.strictObject({
    provider: z.enum(["gemini"]),
    model: ModelId,
    thinking: z.enum(THINKING_LEVELS),
    timeout_ms: TimeoutMs,
  }),
});
export type PipelinePolicy = z.infer<typeof PipelinePolicySchema>;

/** The built-in settings, used when nothing valid is stored. A fresh object on every call, so no
 *  caller can change another's copy. Values are the measured ones (decision record 0001). */
export function defaultPolicy(): PipelinePolicy {
  return {
    speech: { provider: "elevenlabs", model: "scribe_v3" },
    cleanup: { strip_fillers: true },
    correction: {
      mode: "confidence_gated",
      provider: "gemini",
      model: "gemini-3.8-flash",
      thinking: "medium",
      // −0.3 separated the one clip correction could not improve (1.3% unsure words) from the other
      // nine (8.1–14.4%). 2% is the cautious end of that gap: one skipped clip is thin evidence.
      gate: { low_logprob: -0.3, max_low_share: 0.02 },
      timeout_ms: 90_000,
    },
    // Thirty filing calls took 3.5–10.9 s; 30 s leaves room without holding a recording hostage.
    filing: { provider: "gemini", model: "gemini-3.8-flash", thinking: "medium", timeout_ms: 30_000 },
  };
}

export interface ResolvedPolicy {
  policy: PipelinePolicy;
  /** "default" when nothing was stored or what was stored is not valid. */
  source: "stored" | "default";
  /** Why stored settings were refused. Paths and rule names only, safe to log. */
  problems: string[];
}

/** Turns whatever is stored into settings that are safe to run. Bad settings never stop a
 *  recording: the built-in ones run instead, and `problems` says what was wrong.
 *
 *  One mistake anywhere refuses the whole row, including its valid parts: a row that says
 *  mode "off" with a typo elsewhere runs the built-in mode, which calls the paid corrector. The
 *  caller must therefore record `source` with each recording and make a refusal visible. */
export function resolvePolicy(stored: unknown): ResolvedPolicy {
  if (stored === undefined || stored === null) return { policy: defaultPolicy(), source: "default", problems: [] };
  const parsed = PipelinePolicySchema.safeParse(stored);
  if (parsed.success) return { policy: parsed.data, source: "stored", problems: [] };
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(settings)"}: ${issue.code}`);
  return { policy: defaultPolicy(), source: "default", problems };
}

/** The part of a speech-to-text word the gate needs (ScribeWord fits). */
export interface ConfidenceWord {
  logprob: number | undefined;
}

// Checked at run time, not only by type: a draft read back from storage can carry null, and
// null >= -0.3 is true in JavaScript, which would count an unknown word as a trusted one.
function hasValue(word: ConfidenceWord): word is { logprob: number } {
  return typeof word.logprob === "number" && Number.isFinite(word.logprob);
}

/** Share of words the speech model was unsure of, from 0 to 1. A word with no usable confidence
 *  value counts as unsure, since an unknown is not a reason to trust it. Null when there is
 *  nothing to measure: no words, or no word carries a value. */
export function lowConfidenceShare(words: readonly ConfidenceWord[], lowLogprob: number): number | null {
  if (!words.some(hasValue)) return null;
  const trusted = words.filter((w) => hasValue(w) && w.logprob >= lowLogprob).length;
  return (words.length - trusted) / words.length;
}

export const CORRECTION_REASONS = [
  "empty_transcript",
  "mode_off",
  "mode_always",
  "high_confidence",
  "low_confidence",
  "no_confidence_data",
] as const;
export type CorrectionReason = (typeof CORRECTION_REASONS)[number];

export interface CorrectionDecision {
  run: boolean;
  reason: CorrectionReason;
  /** Measured in every mode, so real recordings can show what the gate would have done before
   *  anyone switches to it. Null when it could not be measured. */
  low_share: number | null;
}

export interface SpeechDraft {
  text: string;
  words: readonly ConfidenceWord[];
}

/** Decides whether the corrector runs for one recording, and says why. */
export function decideCorrection(correction: PipelinePolicy["correction"], draft: SpeechDraft): CorrectionDecision {
  const low_share = lowConfidenceShare(draft.words, correction.gate.low_logprob);
  // A correction is a list of edits to the draft; with no draft there is nothing to edit.
  if (draft.text.trim() === "") return { run: false, reason: "empty_transcript", low_share };
  if (correction.mode === "off") return { run: false, reason: "mode_off", low_share };
  if (correction.mode === "always") return { run: true, reason: "mode_always", low_share };
  // Not knowing is not the same as being confident: without a measurement, correct.
  if (low_share === null) return { run: true, reason: "no_confidence_data", low_share };
  return low_share <= correction.gate.max_low_share
    ? { run: false, reason: "high_confidence", low_share }
    : { run: true, reason: "low_confidence", low_share };
}
