import { z } from "zod";
import { isExactPartition } from "./segments.ts";

// The fixed topic list. The model only guesses from these; users correct silently.
export const TAGS = ["money", "feelings", "work", "health", "ideas", "other"] as const;
export type Tag = (typeof TAGS)[number];

// V1 repeats only. Weekly and monthly are out of scope.
export const REPEATS = ["once", "daily", "yearly"] as const;

export const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// The model output contract from architecture §6. Tags stay plain strings so that an unknown
// tag gets dropped by the server rules instead of failing the whole entry.
export const EntryDraftSchema = z.strictObject({
  cleaned_text: z.string(),
  // Spike-only observation: what the model thinks the clip is about, in its own words.
  // Never used for filing; tags below stay the fixed list.
  topic: z.string(),
  tags: z.array(z.string()),
  mood: z.number().int().min(1).max(5).nullable(),
  expenses: z.array(
    z.strictObject({
      amount: z.number().positive(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .nullable(),
      label: z.string(),
    }),
  ),
  reminder: z
    .strictObject({
      title: z.string().min(1),
      fire_at_local: z.string().regex(LOCAL_DATE_TIME),
      repeat: z.enum(REPEATS),
      confidence: z.number().min(0).max(1),
    })
    .nullable(),
});
export type EntryDraft = z.infer<typeof EntryDraftSchema>;

// The same contract as JSON Schema, sent as response_format so decoding is constrained.
// Written by hand because Gemini accepts only a subset of JSON Schema (null via type arrays).
export const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    cleaned_text: { type: "string", description: "What was said, cleaned, in the spoken language." },
    topic: { type: "string", description: "The specific subject in one to three English words, such as football or rent." },
    tags: {
      type: "array",
      items: { type: "string", enum: [...TAGS] },
      minItems: 1,
      maxItems: 3,
      description: "Most important first. Usually one; extra tags only for areas the speaker really talks about.",
    },
    mood: { type: ["integer", "null"], minimum: 1, maximum: 5 },
    expenses: {
      type: "array",
      items: {
        type: "object",
        properties: {
          amount: { type: "number", minimum: 0 },
          currency: { type: ["string", "null"], description: "ISO 4217 code, only if spoken or clearly implied." },
          label: { type: "string" },
        },
        required: ["amount", "currency", "label"],
        additionalProperties: false,
      },
    },
    reminder: {
      type: ["object", "null"],
      properties: {
        title: { type: "string" },
        fire_at_local: { type: "string", description: "Local date and time, YYYY-MM-DDTHH:mm." },
        repeat: { type: "string", enum: [...REPEATS] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["title", "fire_at_local", "repeat", "confidence"],
      additionalProperties: false,
    },
  },
  required: ["cleaned_text", "topic", "tags", "mood", "expenses", "reminder"],
  additionalProperties: false,
} as const;

// The two-step pipeline's filing step reads a finished transcript, so it fills every field but the
// text. Being strict, the schema also rejects a filing that tries to rewrite the transcript.
export const FilingSchema = EntryDraftSchema.omit({ cleaned_text: true });
export type Filing = z.infer<typeof FilingSchema>;

const { cleaned_text: _text, ...FILING_PROPERTIES } = RESPONSE_SCHEMA.properties;
export const FILING_RESPONSE_SCHEMA = {
  ...RESPONSE_SCHEMA,
  properties: FILING_PROPERTIES,
  required: RESPONSE_SCHEMA.required.filter((field) => field !== "cleaned_text"),
};

// Things the server tells the app to point out on the confirm screen, so the app never re-derives
// a threshold. Architecture §6 rules 4 and 5, plus the language guard from the Scribe result.
export const REVIEW_FLAGS = ["language_uncertain", "reminder_low_confidence", "amount_no_currency"] as const;

// The frozen shape the server returns to the app for one recording (Phase 0). It is the corrected
// transcript plus the filing, with the model-side `topic` left out and the tags already checked
// against the fixed list. Adding a field later is safe; renaming or removing one is not.
export const PipelineResultSchema = FilingSchema.omit({ topic: true, tags: true })
  .extend({
    /** The draft with the checked corrections applied: NFC and trimmed, empty when nothing was said. */
    transcript: z.string(),
    /** The transcript cut into tappable pieces; joined, they are exactly the transcript. */
    segments: z.array(z.string().min(1)),
    /** What Scribe detected; null when it did not say. */
    language: z.strictObject({
      code: z.string().nullable(),
      probability: z.number().min(0).max(1).nullable(),
    }),
    tags: z.array(z.enum(TAGS)).min(1).max(3),
    review: z.array(z.enum(REVIEW_FLAGS)),
  })
  .refine((result) => result.transcript === result.transcript.normalize("NFC").trim(), {
    message: "the transcript must be NFC and trimmed",
    path: ["transcript"],
  })
  .refine((result) => isExactPartition(result.transcript, result.segments), {
    message: "segments must join back to the transcript exactly",
    path: ["segments"],
  });
export type PipelineResult = z.infer<typeof PipelineResultSchema>;
