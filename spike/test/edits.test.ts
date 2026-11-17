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

test("English words are never removed, translated or spelt in Burmese", () => {
  assert.equal(rejectReason(DRAFT, edit("AI model", "အေအိုင် မော်ဒယ်", "misheard"), LISTENED), "removes English");
  assert.equal(rejectReason(DRAFT, edit("AI model", "AI models", "spelling"), LISTENED), undefined);
});

test("a listening corrector may write a spoken English word in English letters, or swap a misheard one", () => {
  const draft = "အခန်းထဲမှာ လပ်တော့ရှေ့ကို ထိုင်တယ်။ detail တွေပေးတယ်။";
  assert.equal(rejectReason(draft, edit("လပ်တော့ရှေ့", "laptop ရှေ့", "wrong_script"), LISTENED), undefined);
  assert.equal(rejectReason(draft, edit("detail တွေ", "data တွေ", "misheard"), LISTENED), undefined);
  assert.equal(rejectReason(draft, edit("လပ်တော့ရှေ့", "laptop ရှေ့", "wrong_script"), TEXT_ONLY), "needs the audio");
  assert.equal(rejectReason(draft, edit("detail", "summary", "spelling"), LISTENED), "changes English", "a spelling fix can't swap English words");
});

test("the first pipeline's rules can still be switched on, to reproduce its results", () => {
  const draft = "အခန်းထဲမှာ လပ်တော့ရှေ့ကို ထိုင်တယ်။";
  const first = { listened: true, strictEnglish: true, exactQuotes: true };
  assert.equal(rejectReason(draft, edit("လပ်တော့ရှေ့", "laptop ရှေ့", "wrong_script"), first), "changes English");
  assert.equal(rejectReason(draft, edit("လပ်တော့ ရှေ့", "laptop ရှေ့", "wrong_script"), first), "not found");
});

test("a quote off by a space or a slipped letter still finds its place", () => {
  const draft = "ကျွန်တော် မနေ့ညက ဘောလုံးပွဲကြည့်ပြီး အိပ်တယ်။";
  const result = applyEdits(draft, [edit("မနေ့ညကဘောလုံးပွဲကြည့်", "မနေ့ညက ဘောလုံးပွဲ ကြည့်", "misheard")], LISTENED);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.nearMatches, 1);
  assert.equal(result.accepted[0]?.from, "မနေ့ညက ဘောလုံးပွဲကြည့်", "the applied edit quotes the draft as it is");
});

test("Burmese marks stored in another order still match", () => {
  // The draft has asat before the dot below (U+103A U+1037); the model quotes the NFC order.
  const draft = "ဒီနေ့ ဆင့်တိုင်း သွားမယ်";
  const quote = "ဆင့်တိုင်း";
  assert.equal(applyEdits(draft, [edit(quote, "ဆင့်တိုင်းပဲ", "misheard")], LISTENED).accepted.length, 1);
  assert.deepEqual(
    applyEdits(draft, [edit(quote, "ဆင့်တိုင်းပဲ", "misheard")], { listened: true, exactQuotes: true }).dropped.map((d) => d.reason),
    ["not found"],
  );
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

test("edits over the total budget are dropped largest first until the rest fit", () => {
  // Budget: 35% of 20 code points = 7. Changes: big → 7, aa → 2, bb → 2. All three together (11)
  // are over budget; dropping the largest (7) leaves 4, which fits.
  const draft = "big aa bb cc dd ee f";
  const edits = [edit("big", "nnnnnnn", "misheard"), edit("aa", "zz", "misheard"), edit("bb", "yy", "misheard")];
  const result = applyEdits(draft, edits, LISTENED);
  assert.ok(MAX_TOTAL_CHANGE * [...draft].length === 7, "test setup: the budget must be 7");
  assert.equal(result.text, "big zz yy cc dd ee f", "the two small edits apply, the big one does not");
  assert.deepEqual(result.accepted.map((e) => e.from), ["aa", "bb"]);
  assert.deepEqual(result.dropped, [{ edit: edits[0], reason: "rewrite rejected" }]);
});

test("a rewrite made of many equal edits keeps only what fits the budget", () => {
  const draft = "ab cd ef gh ij kl mn op qr st";
  const edits = ["ab", "cd", "ef", "gh", "ij", "kl"].map((w) => edit(w, "zzz", "misheard"));
  const result = applyEdits(draft, edits, LISTENED);
  // Budget: 35% of 29 = 10.1. Each edit changes 3, so only 3 of the 6 fit.
  assert.equal(result.accepted.length, 3);
  assert.equal(result.dropped.filter((d) => d.reason === "rewrite rejected").length, 3);
  const applied = result.accepted.reduce((sum) => sum + 3, 0);
  assert.ok(applied <= MAX_TOTAL_CHANGE * [...draft].length, "what was applied fits the budget");
});
