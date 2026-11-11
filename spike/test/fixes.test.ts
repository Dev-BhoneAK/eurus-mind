import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeForScoring } from "../src/cer.ts";
import { checkText, findFixes, scored } from "../src/fixes.ts";

const DRAFT = "ဒီနေ့ သေးသန့် ကြည့်တယ်။ ပြီးတော့ လပ်တော့ ရှေ့မှာ ထိုင်တယ်။";
const KEY = "ဒီနေ့ သီးသန့် ကြည့်တယ်။ ပြီးတော့ laptop ရှေ့မှာ ထိုင်တယ်။";

test("scoring characters match cer.ts", () => {
  const sample = "AI​ model၊ ၉၀၀၀ ကျပ်! Hello";
  assert.deepEqual(scored(sample).chars, normalizeForScoring(sample));
});

test("each difference between draft and key is one fix, and English ones are marked", () => {
  const { fixes } = findFixes(DRAFT, KEY);
  assert.equal(fixes.length, 2);
  assert.equal(fixes[0]?.cost, 1, "သေး → သီး is one letter");
  assert.equal(fixes[0]?.english, false);
  assert.equal(fixes[1]?.english, true, "လပ်တော့ → laptop");
});

test("changes two letters apart are one fix", () => {
  const { fixes } = findFixes("ကခဂဃင", "ကXဂYင");
  assert.equal(fixes.length, 1);
  assert.equal(fixes[0]?.cost, 2);
});

test("the key itself makes every fix and nothing else", () => {
  const set = findFixes(DRAFT, KEY);
  const check = checkText(set, KEY);
  assert.deepEqual(check.fixed, [true, true]);
  assert.equal(check.errors, 0);
  assert.deepEqual(check.newErrors, []);
});

test("the draft makes no fix and breaks nothing", () => {
  const set = findFixes(DRAFT, KEY);
  const check = checkText(set, DRAFT);
  assert.deepEqual(check.fixed, [false, false]);
  assert.equal(check.errors, set.fixes.reduce((sum, f) => sum + f.cost, 0));
  assert.deepEqual(check.newErrors, []);
});

test("a wrong change where the draft was right is a new error, and it can spoil a fix beside it", () => {
  const set = findFixes(DRAFT, KEY);
  const wrongElsewhere = KEY.replace("ထိုင်တယ်", "ထိုင်ခဲ့တယ်");
  const check = checkText(set, wrongElsewhere);
  assert.deepEqual(check.fixed, [true, true]);
  assert.equal(check.newErrors.length, 1);
  assert.match(check.text.slice(...check.newErrors[0]!.text), /ခဲ့/);
  // The fix itself (ေ → ီ) is right, but the letter right after it (း) is lost.
  const spoilt = KEY.replace("သီးသန့်", "သီသန့်");
  assert.deepEqual(checkText(set, spoilt).fixed, [false, true]);
});
