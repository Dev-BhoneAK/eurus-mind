import assert from "node:assert/strict";
import { test } from "node:test";
import { PipelineResultSchema } from "../src/contract.ts";

const VALID = {
  transcript: "နေကောင်းလား သတိရပါတယ်",
  segments: ["နေကောင်းလား ", "သတိရပါတယ်"],
  language: { code: "mya", probability: 0.98 },
  tags: ["feelings"],
  mood: 4,
  expenses: [{ amount: 500, currency: null, label: "ထမင်း" }],
  reminder: { title: "ဆေးသောက်", fire_at_local: "2026-11-13T09:00", repeat: "daily", confidence: 0.5 },
  review: ["amount_no_currency", "reminder_low_confidence"],
};

const fails = (change: Record<string, unknown>): boolean => !PipelineResultSchema.safeParse({ ...VALID, ...change }).success;

test("a complete result passes", () => {
  assert.ok(PipelineResultSchema.safeParse(VALID).success);
});

test("an entry with no speech is a valid empty result", () => {
  const silent = { ...VALID, transcript: "", segments: [], tags: ["other"], mood: null, expenses: [], reminder: null, review: [] };
  assert.ok(PipelineResultSchema.safeParse(silent).success);
});

test("the language may be unknown", () => {
  assert.ok(PipelineResultSchema.safeParse({ ...VALID, language: { code: null, probability: null } }).success);
  assert.ok(fails({ language: { code: "mya", probability: 1.5 } }));
});

test("segments must join back to the transcript exactly", () => {
  assert.ok(fails({ segments: ["နေကောင်းလား", "သတိရပါတယ်"] }), "a lost space");
  assert.ok(fails({ segments: ["နေကောင်းလား ", "", "သတိရပါတယ်"] }), "an empty piece");
  assert.ok(fails({ segments: ["နေကောင်းလား ", "သတိယားပါတယ်"] }), "different text");
});

test("the transcript must be NFC and trimmed", () => {
  assert.ok(fails({ transcript: "နေကောင်းလား သတိရပါတယ် ", segments: ["နေကောင်းလား ", "သတိရပါတယ် "] }));
  assert.ok(fails({ transcript: "é", segments: ["é"] }));
});

test("tags come from the fixed list, one to three of them", () => {
  assert.ok(fails({ tags: ["food"] }));
  assert.ok(fails({ tags: [] }));
  assert.ok(fails({ tags: ["money", "feelings", "work", "health"] }));
});

test("fields the contract does not name are rejected, the model-side topic included", () => {
  assert.ok(fails({ topic: "football" }));
  assert.ok(fails({ cleaned_text: "x" }));
  assert.ok(fails({ language: { code: "mya", probability: 0.9, extra: true } }));
});

test("review flags are limited to the known ones", () => {
  assert.ok(fails({ review: ["something_new"] }));
});

test("the filing rules still apply: no currency code in lower case, no zero amounts, no weekly repeat", () => {
  assert.ok(fails({ expenses: [{ amount: 500, currency: "thb", label: "x" }] }));
  assert.ok(fails({ expenses: [{ amount: 0, currency: "THB", label: "x" }] }));
  assert.ok(fails({ reminder: { ...VALID.reminder, repeat: "weekly" } }));
});
