import assert from "node:assert/strict";
import { test } from "node:test";
import { clustersOf, snapToSyllables, withContext } from "../src/clusters.ts";
import { markDiff } from "../src/compare-page.ts";

test("ါ ာ း stay with their consonant, and a stacked consonant stays whole", () => {
  assert.deepEqual(clustersOf("လေး"), ["လေး"]);
  assert.deepEqual(clustersOf("ဖြော"), ["ဖြော"]);
  assert.deepEqual(clustersOf("ဗုဒ္ဓ"), ["ဗု", "ဒ္ဓ"]);
});

test("a range is widened to whole syllables, final consonant included", () => {
  const text = "ဆင့်တိုင်း";
  assert.deepEqual(snapToSyllables(text, 0, 1), [0, "ဆင့်".length], "ဆ alone becomes ဆင့်");
  assert.deepEqual(snapToSyllables(text, 1, 3), [0, "ဆင့်".length], "starting at င့် reaches back to ဆ");
});

test("context stops at a line break", () => {
  const text = "ပထမ\nဒုတိယ တတိယ";
  const at = text.indexOf("တတိယ");
  const [start] = withContext(text, at, at + "တတိယ".length, 10);
  assert.equal(start, text.indexOf("ဒုတိယ"));
});

test("only the clusters that differ are marked, and text is escaped", () => {
  assert.deepEqual(markDiff("အဆီဘူး", "အဆီဘု", "off"), ['အဆီ<mark class="off">ဘူး</mark>', 'အဆီ<mark class="off">ဘု</mark>']);
  assert.deepEqual(markDiff("<b>", "<b>", "off"), ["&lt;b&gt;", "&lt;b&gt;"]);
});
