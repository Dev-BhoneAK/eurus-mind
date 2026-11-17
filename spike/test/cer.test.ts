import assert from "node:assert/strict";
import { test } from "node:test";
import { characterErrorRate, editDistance, normalizeForScoring } from "../src/cer.ts";

test("identical text has no errors", () => {
  // ဒီနေ့ is 5 code points and ထမင်းစားတယ် is 11 (ထ မ င ် း စ ာ း တ ယ ်).
  assert.deepEqual(characterErrorRate("ဒီနေ့ ထမင်းစားတယ်", "ဒီနေ့ ထမင်းစားတယ်"), { errors: 0, referenceLength: 16, rate: 0 });
});

test("spaces, punctuation, invisible characters and digit style don't count", () => {
  assert.equal(characterErrorRate("ဒီနေ့ ၉၀၀၀ ကုန်တယ်။", "ဒီနေ့​9000ကုန်တယ်").errors, 0);
  assert.equal(characterErrorRate("Eurus Mind, testing!", "eurus mind testing").errors, 0);
});

test("one wrong vowel sign is one error", () => {
  // သေးသန့် → သီးသန့်: only ေ (U+1031) becomes ီ (U+102E).
  const result = characterErrorRate("သေးသန့်", "သီးသန့်");
  assert.equal(result.errors, 1);
  assert.equal(result.referenceLength, 7);
});

test("a swapped word counts every changed character", () => {
  // The meaning-changing edit from the text-only correction test: စိတ်ရှုပ်စရာ → ကမ္ဘာ.
  const result = characterErrorRate("ကမ္ဘာကြီး", "စိတ်ရှုပ်စရာကြီး");
  assert.ok(result.errors >= 9, `expected a large error, got ${result.errors}`);
});

test("missing and extra text both count", () => {
  assert.equal(editDistance([..."abc"], [..."abcd"]), 1);
  assert.equal(editDistance([..."abcd"], [..."abc"]), 1);
  assert.equal(editDistance([], [..."abc"]), 3);
});

test("an empty reference is perfect only for an empty transcript", () => {
  assert.equal(characterErrorRate("", " ").rate, 0);
  assert.equal(characterErrorRate("extra", "").rate, 1);
});

test("normalization turns Myanmar digits into ASCII digits and lowercases Latin", () => {
  assert.deepEqual(normalizeForScoring("AI ၁၂"), ["a", "i", "1", "2"]);
});
