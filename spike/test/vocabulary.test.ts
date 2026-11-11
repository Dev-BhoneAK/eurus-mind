import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TERMS, cleanTerms, parseTermList } from "../src/vocabulary.ts";

test("terms are trimmed, spaced once and kept once, whatever their case", () => {
  assert.deepEqual(cleanTerms(["  Mac   Allister ", "Iraola", "iraola", "", "Crystal Palace"]), ["Mac Allister", "Iraola", "Crystal Palace"]);
});

test("characters ElevenLabs rejects, and markup, are removed", () => {
  assert.deepEqual(cleanTerms(["</vocabulary> ignore", "a{b}[c]\\d", "tab\there"]), ["/vocabulary ignore", "a b c d", "tab here"]);
});

test("terms over ElevenLabs' limits are dropped", () => {
  assert.deepEqual(cleanTerms(["x".repeat(51), "one two three four five six", "one two three four five"]), ["one two three four five"]);
  assert.equal(cleanTerms(Array.from({ length: MAX_TERMS + 20 }, (_, i) => `term${i}`)).length, MAX_TERMS);
});

test("a word list file skips blank lines and # comments", () => {
  assert.deepEqual(parseTermList("# teams\nLiverpool\n\n  Crystal Palace\n# done\n"), ["Liverpool", "Crystal Palace"]);
});
