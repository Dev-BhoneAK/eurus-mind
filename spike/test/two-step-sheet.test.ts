import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryDraft, Tag } from "../src/contract.ts";
import { TWO_STEP_HEADER, changedFields, describeCorrection, twoStepRow, type Filed, type TwoStepResult } from "../src/two-step-sheet.ts";

function filed(entry: Partial<EntryDraft>, tags: Tag[] = ["health"]): Filed {
  return {
    entry: { cleaned_text: "text", topic: "medicine", tags, mood: 3, expenses: [], reminder: null, ...entry },
    tags,
    notes: [],
    ms: 3000,
    attempts: 1,
    usage: {},
  };
}

const RESULT: TwoStepResult = {
  clip: "1.m4a",
  hasKey: true,
  scribeMs: 20000,
  correction: {
    ms: 60000,
    proposed: [
      { from: "သေးသန့်", to: "သီးသန့်", kind: "spelling" },
      { from: "လပ်တော့", to: "laptop", kind: "wrong_script" },
      { from: "nowhere", to: "x", kind: "misheard" },
    ],
    accepted: [
      { from: "သေးသန့်", to: "သီးသန့်", kind: "spelling" },
      { from: "လပ်တော့", to: "laptop", kind: "wrong_script" },
    ],
    dropped: [{ edit: { from: "nowhere", to: "x", kind: "misheard" }, reason: "not found" }],
    nearMatches: 0,
  },
  fixCheck: { fixes: 4, made: 2, newErrors: 1 },
  before: {
    text: "draft text",
    score: { errors: 10, referenceLength: 200, rate: 0.05 },
    filing: filed({ topic: "laptop" }, ["work"]),
    totalMs: 23000,
  },
  after: {
    text: "corrected text",
    score: { errors: 4, referenceLength: 200, rate: 0.02 },
    filing: filed({ topic: "Laptop", expenses: [{ amount: 500, currency: "THB", label: "ဆေး" }] }, ["work", "money"]),
    totalMs: 83000,
  },
};

const cellsOf = (row: string[]) => (name: string): string | undefined => row[TWO_STEP_HEADER.indexOf(name)];

test("every field has a before column and, right after it, an after column", () => {
  assert.equal(new Set(TWO_STEP_HEADER).size, TWO_STEP_HEADER.length);
  for (const field of ["transcript", "errors vs answer key", "topic", "tags", "mood", "amounts", "reminder", "seconds"]) {
    const at = TWO_STEP_HEADER.indexOf(`${field} (before)`);
    assert.notEqual(at, -1, field);
    assert.equal(TWO_STEP_HEADER[at + 1], `${field} (after)`);
  }
});

test("a clip with an answer key shows both texts, the applied changes, error rates and both filings", () => {
  const row = twoStepRow(RESULT, "ElevenLabs scribe_v2 + gemini-test");
  assert.equal(row.length, TWO_STEP_HEADER.length);
  const cell = cellsOf(row);
  assert.equal(cell("clip"), "1.m4a");
  assert.equal(cell("transcript (before)"), "draft text");
  assert.equal(cell("transcript (after)"), "corrected text");
  assert.equal(cell("gemini changes"), "2 of 3 applied; dropped: 1 not found\n✓ သေးသန့် → သီးသန့်\n✓ လပ်တော့ → laptop\n✗ nowhere → x (not found)");
  assert.equal(cell("errors vs answer key (before)"), "5.0% (10 of 200 characters)");
  assert.equal(cell("errors vs answer key (after)"), "2.0% (4 of 200 characters); made 2 of your 4 fixes, 1 new error");
  assert.equal(cell("topic (before)"), "laptop");
  assert.equal(cell("topic (after)"), "Laptop");
  assert.equal(cell("tags (before)"), "work");
  assert.equal(cell("tags (after)"), "work, money");
  assert.equal(cell("mood (after)"), "3");
  assert.equal(cell("amounts (before)"), "(none)");
  assert.equal(cell("amounts (after)"), "500 THB ဆေး");
  assert.equal(cell("reminder (after)"), "(none)");
  assert.equal(cell("seconds (before)"), "23.0");
  assert.equal(cell("seconds (after)"), "83.0");
  assert.equal(cell("comment"), "");
});

test("without an answer key, the error columns say so", () => {
  const { score: _before, ...before } = RESULT.before;
  const { score: _after, ...after } = RESULT.after;
  const cell = cellsOf(twoStepRow({ ...RESULT, hasKey: false, fixCheck: undefined, before, after }, "m"));
  assert.equal(cell("errors vs answer key (before)"), "no answer key");
  assert.equal(cell("errors vs answer key (after)"), "no answer key");
});

test("a failed correction leaves the after side unfiled and says why", () => {
  const result: TwoStepResult = { ...RESULT, correction: { ms: 240000, error: "timed out" }, fixCheck: undefined, after: {} };
  const cell = cellsOf(twoStepRow(result, "m"));
  assert.equal(cell("transcript (after)"), "FAILED: timed out");
  assert.equal(cell("gemini changes"), "FAILED: timed out");
  assert.equal(cell("errors vs answer key (after)"), "");
  assert.equal(cell("topic (after)"), "(not filed: no transcript)");
  assert.equal(cell("tags (after)"), "");
  assert.equal(cell("seconds (after)"), "");
  assert.equal(cell("topic (before)"), "laptop", "the before side still stands");
});

test("a failed filing says so in the topic column", () => {
  const { filing: _filing, ...before } = RESULT.before;
  const cell = cellsOf(twoStepRow({ ...RESULT, before: { ...before, filingError: "HTTP 503: busy" } }, "m"));
  assert.equal(cell("topic (before)"), "FAILED: HTTP 503: busy");
  assert.equal(cell("tags (before)"), "");
});

test("an empty correction reads as nothing applied", () => {
  assert.equal(describeCorrection({ ms: 1, proposed: [], accepted: [], dropped: [] }), "0 of 0 applied");
});

test("changed fields ignore a topic that differs only in case", () => {
  assert.deepEqual(changedFields(RESULT.before.filing ?? filed({}), RESULT.after.filing ?? filed({})), ["tags", "amounts"]);
  assert.deepEqual(changedFields(filed({}), filed({})), []);
  assert.deepEqual(changedFields(filed({ mood: 2 }), filed({ mood: 4 })), ["mood"]);
});
