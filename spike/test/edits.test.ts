import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TOTAL_CHANGE, applyEdits, rejectReason, type Edit } from "../src/edits.ts";

const LISTENED = { listened: true };
const TEXT_ONLY = { listened: false };
const DRAFT = "ဒီနေ့ သေးသန့်ကြည့်ရင် ဆုံးမရှည်လေးတစ်ပုဒ် ဖတ်တယ်။ အာ AI model အကြောင်း ၉၀၀၀ ကုန်တယ်။";

const edit = (from: string, to: string, kind: Edit["kind"]): Edit => ({ from, to, kind });

test("a small spelling fix is applied", () => {
  const result = applyEdits(DRAFT, [edit("သေးသန့်", "သီးသန့်", "spelling")], TEXT_ONLY);
  assert.ok(result.text.includes("သီးသန့်ကြည့်ရင်"));
  assert.equal(result.accepted.length, 1);
  assert.deepEqual(result.dropped, []);
});

test("a misheard word is fixed only by a corrector that listened", () => {
  const misheard = edit("ဆုံးမ", "ဆောင်းပါး", "misheard");
  assert.equal(rejectReason(DRAFT, misheard, LISTENED), undefined);
  assert.equal(rejectReason(DRAFT, misheard, TEXT_ONLY), "needs the audio");
  assert.equal(rejectReason(DRAFT, edit("ဆုံးမ", "ဆောင်းပါး", "spelling"), LISTENED), "change too big");
});

test("edits that can't be placed exactly once are dropped", () => {
  assert.equal(rejectReason(DRAFT, edit("မရှိဘူး", "x", "misheard"), LISTENED), "not found");
  assert.equal(rejectReason(DRAFT, edit("တယ်", "တဲ့", "spelling"), LISTENED), "appears more than once");
  assert.equal(rejectReason(DRAFT, edit("ဒီနေ့", "ဒီနေ့", "spelling"), LISTENED), "no change");
  assert.equal(rejectReason(DRAFT, edit(" ", "", "filler"), LISTENED), "not found");
});

test("numbers are never changed, whatever the kind", () => {
  assert.equal(rejectReason(DRAFT, edit("၉၀၀၀", "၇၀၀၀", "misheard"), LISTENED), "changes a number");
  assert.equal(rejectReason(DRAFT, edit("၉၀၀၀ ကုန်", "9000 ကုန်", "spelling"), LISTENED), undefined, "same number, other digits");
});

test("English words keep their English letters", () => {
  assert.equal(rejectReason(DRAFT, edit("AI model", "အေအိုင် မော်ဒယ်", "misheard"), LISTENED), "changes English");
  assert.equal(rejectReason(DRAFT, edit("AI model", "AI models", "spelling"), LISTENED), undefined);
});

test("a correction may remove a foreign script but never add one", () => {
  const withThai = "ဒီနေ့ ไหม သွားမယ်";
  assert.equal(rejectReason(withThai, edit("ไหม", "မလား", "wrong_script"), LISTENED), undefined);
  assert.equal(rejectReason(withThai, edit("ไหม", "မလား", "wrong_script"), TEXT_ONLY), "needs the audio");
  assert.equal(rejectReason(DRAFT, edit("ဒီနေ့", "วันนี้", "misheard"), LISTENED), "adds a foreign script");
});

test("a filler edit may only delete", () => {
  assert.equal(rejectReason(DRAFT, edit("အာ AI", "AI", "filler"), TEXT_ONLY), undefined);
  assert.equal(rejectReason(DRAFT, edit("ဒီနေ့", "မနေ့က", "filler"), LISTENED), "not a deletion");
});

test("edits apply in draft order, whatever order they arrive in", () => {
  const result = applyEdits(
    DRAFT,
    [edit("ဆုံးမ", "ဆောင်းပါး", "misheard"), edit("သေးသန့်", "သီးသန့်", "spelling"), edit("အာ AI", "AI", "filler")],
    LISTENED,
  );
  assert.equal(result.text, "ဒီနေ့ သီးသန့်ကြည့်ရင် ဆောင်းပါးရှည်လေးတစ်ပုဒ် ဖတ်တယ်။ AI model အကြောင်း ၉၀၀၀ ကုန်တယ်။");
  assert.equal(result.accepted.length, 3);
});

test("of two overlapping edits, the first in the draft wins", () => {
  const result = applyEdits(DRAFT, [edit("သန့်ကြည့်", "သန့် ကြည့်", "spelling"), edit("သေးသန့်", "သီးသန့်", "spelling")], LISTENED);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["overlaps another edit"],
  );
  assert.ok(result.text.includes("သီးသန့်ကြည့်ရင်"));
});

test("many small edits that add up to a rewrite are all rejected", () => {
  const draft = "ab cd ef gh ij kl mn op qr st";
  const edits = ["ab", "cd", "ef", "gh", "ij"].map((w) => edit(w, "zz", "misheard"));
  const result = applyEdits(draft, edits, LISTENED);
  assert.ok(10 > MAX_TOTAL_CHANGE * [...draft].length, "test setup: the total change must exceed the cap");
  assert.equal(result.text, draft);
  assert.equal(result.accepted.length, 0);
  assert.ok(result.dropped.every((d) => d.reason === "rewrite rejected"));
});
