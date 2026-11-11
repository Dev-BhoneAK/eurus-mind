import assert from "node:assert/strict";
import { test } from "node:test";
import { editSegment, isExactPartition, segmentTranscript } from "../src/segments.ts";

test("two Burmese phrases become two pieces, each keeping the space after it", () => {
  assert.deepEqual(segmentTranscript("နေကောင်းလား သတိရပါတယ်"), ["နေကောင်းလား ", "သတိရပါတယ်"]);
});

test("English words split on spaces too", () => {
  assert.deepEqual(segmentTranscript("I miss you"), ["I ", "miss ", "you"]);
});

test("an English word or an amount glued to Burmese becomes its own piece", () => {
  assert.deepEqual(segmentTranscript("ဖုန်းကိုlaptopနဲ့ချိတ်တယ်"), ["ဖုန်းကို", "laptop", "နဲ့ချိတ်တယ်"]);
  assert.deepEqual(segmentTranscript("500ကျပ်ပေးတယ်"), ["500", "ကျပ်ပေးတယ်"]);
  assert.deepEqual(segmentTranscript("Foodpanda ကနေ"), ["Foodpanda ", "ကနေ"]);
});

test("the Burmese full stop stays with the word it ends", () => {
  assert.deepEqual(segmentTranscript("Foodpanda။"), ["Foodpanda။"]);
  assert.deepEqual(segmentTranscript("သွားမယ်။ Foodpanda"), ["သွားမယ်။ ", "Foodpanda"]);
});

test("runs of spaces and line breaks stay with the piece before them", () => {
  assert.deepEqual(segmentTranscript("a   b"), ["a   ", "b"]);
  assert.deepEqual(segmentTranscript("a\nb"), ["a\n", "b"]);
  assert.deepEqual(segmentTranscript("  hello world"), ["  hello ", "world"]);
});

test("text is returned in NFC", () => {
  assert.deepEqual(segmentTranscript("é x"), ["é ", "x"]);
});

test("nothing said gives no pieces", () => {
  assert.deepEqual(segmentTranscript(""), []);
  assert.deepEqual(segmentTranscript("   "), []);
});

test("whatever the text, the pieces join back to it and only the first may start with a space", () => {
  const fragments = ["နေကောင်းလား", "laptop", "500", "။", " ", "   ", "\n", "နဲ့", "​", "é"];
  let checked = 0;
  const visit = (text: string, depth: number): void => {
    if (/\S/u.test(text)) {
      const pieces = segmentTranscript(text);
      assert.equal(pieces.join(""), text.normalize("NFC"), JSON.stringify(text));
      assert.ok(pieces.every((piece) => piece.length > 0), JSON.stringify(text));
      assert.ok(pieces.slice(1).every((piece) => !/^\s/u.test(piece)), JSON.stringify(text));
      checked++;
    }
    if (depth < 4) for (const fragment of fragments) visit(text + fragment, depth + 1);
  };
  visit("", 0);
  assert.ok(checked > 10_000);
});

test("pieces are an exact partition only if they join to the text and none is empty", () => {
  assert.equal(isExactPartition("a b", ["a ", "b"]), true);
  assert.equal(isExactPartition("", []), true);
  assert.equal(isExactPartition("a b", ["a", "b"]), false, "a lost space");
  assert.equal(isExactPartition("a b", ["a ", "", "b"]), false, "an empty piece");
  assert.equal(isExactPartition("a b", ["a ", "c"]), false, "different text");
});

test("fixing one piece gives the exact heard-and-meant pair and keeps the spacing", () => {
  const edit = editSegment(["နေကောင်းလား ", "သတိယား"], 1, "သတိရ");
  assert.deepEqual(edit.segments, ["နေကောင်းလား ", "သတိရ"]);
  assert.deepEqual(edit.correction, { index: 1, before: "သတိယား", after: "သတိရ" });

  const middle = editSegment(["a ", "wrong ", "c"], 1, " right ");
  assert.deepEqual(middle.segments, ["a ", "right ", "c"], "trailing space kept, typed padding ignored");
  assert.deepEqual(editSegment(["  a ", "b"], 0, "z").segments, ["  z ", "b"], "leading space kept");
});

test("typing nothing removes the piece; a piece that does not exist is an error", () => {
  const removed = editSegment(["a ", "um ", "b"], 1, "  ");
  assert.deepEqual(removed.segments, ["a ", "b"]);
  assert.deepEqual(removed.correction, { index: 1, before: "um", after: "" });
  assert.throws(() => editSegment(["a"], 3, "x"), RangeError);
  assert.throws(() => editSegment(["a ", " "], 1, "x"), RangeError);
});

test("an edited piece list still joins to a text that segments again to the same pieces", () => {
  const edited = editSegment(segmentTranscript("နေကောင်းလား သတိယား"), 1, "သတိရ").segments;
  assert.deepEqual(segmentTranscript(edited.join("")), edited);
});
