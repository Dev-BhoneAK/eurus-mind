import assert from "node:assert/strict";
import { test } from "node:test";
import { findQuote } from "../src/quotes.ts";

const DRAFT = "ကျွန်တော် မနေ့ညက ဘောလုံးပွဲကြည့်ပြီး အိပ်တယ်။ ဒီနေ့ အလုပ်သွားတယ်။";

const slice = (span: ReturnType<typeof findQuote>): string =>
  typeof span === "string" ? span : DRAFT.slice(span.start, span.end);

test("an exact quote is found where it is", () => {
  const span = findQuote(DRAFT, "ဘောလုံးပွဲ", false);
  assert.deepEqual(span, { start: DRAFT.indexOf("ဘောလုံးပွဲ"), end: DRAFT.indexOf("ဘောလုံးပွဲ") + "ဘောလုံးပွဲ".length, exact: true });
});

test("a quote that appears twice is ambiguous, tolerant or not", () => {
  assert.equal(findQuote(DRAFT, "တယ်", false), "appears more than once");
  assert.equal(findQuote(DRAFT, "တယ်", true), "appears more than once");
});

test("spacing differences are forgiven only when tolerant", () => {
  assert.equal(findQuote(DRAFT, "မနေ့ညကဘောလုံးပွဲ", false), "not found");
  assert.equal(slice(findQuote(DRAFT, "မနေ့ညကဘောလုံးပွဲ", true)), "မနေ့ညက ဘောလုံးပွဲ");
});

test("a long quote may slip one letter in ten; a short one may not", () => {
  // ညက → ညမ: one letter wrong in a quote of more than ten characters.
  assert.equal(slice(findQuote(DRAFT, "မနေ့ညမ ဘောလုံးပွဲကြည့်", true)), "မနေ့ညက ဘောလုံးပွဲကြည့်");
  assert.equal(findQuote(DRAFT, "အိပ်ပယ်", true), "not found");
});

test("a quote that is nothing like the draft is not found", () => {
  assert.equal(findQuote(DRAFT, "Liverpool ဒါနဲ့ပတ်သက်တဲ့", true), "not found");
  assert.equal(findQuote(DRAFT, "   ", true), "not found");
});

test("a near match that fits two places is ambiguous", () => {
  const twice = "ဘောလုံးပွဲကြည့်တယ်။ ဘောလုံးပွဲကြည့်တယ်။";
  assert.equal(findQuote(twice, "ဘောလုံးပွဲကြည့်ပယ်", true), "appears more than once");
});

test("zero-width characters in the draft don't hide a quote", () => {
  const draft = "ဒီနေ့​ အလုပ်‌သွားတယ်";
  const span = findQuote(draft, "ဒီနေ့ အလုပ်သွားတယ်", true);
  assert.ok(typeof span !== "string");
  assert.equal(span.exact, false);
  assert.equal(draft.slice(span.start, span.end), draft);
});
