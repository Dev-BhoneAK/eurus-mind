import assert from "node:assert/strict";
import { test } from "node:test";
import { stripFillers } from "../src/fillers.ts";

test("a standalone filler token is removed, its spacing collapsing to one", () => {
  const r = stripFillers("ကျွန်တော် အဲ ဒီနေ့က သွားတယ်");
  assert.equal(r.text, "ကျွန်တော် ဒီနေ့က သွားတယ်");
  assert.equal(r.removedFillers, 1);
  assert.equal(r.removedRepeats, 0);
});

test("a compound that merely starts with a filler token is kept whole", () => {
  // အဲ့ဒီ ("that") and အဲ့လိုမျိုး ("like that") are not in the filler set, and must not be
  // touched by a substring match.
  const r = stripFillers("အဲ့ဒီ Aesthetic Clinic ကို အဲ့လိုမျိုး သွားတယ်");
  assert.equal(r.text, "အဲ့ဒီ Aesthetic Clinic ကို အဲ့လိုမျိုး သွားတယ်");
  assert.equal(r.removedFillers, 0);
});

test("every filler token in the set is recognised standalone", () => {
  for (const filler of ["အဲ", "ဟို", "အမ်း"]) {
    const r = stripFillers(`a ${filler} b`);
    assert.equal(r.text, "a b", filler);
    assert.equal(r.removedFillers, 1, filler);
  }
});

test("an immediate repeat collapses to one copy, a non-adjacent repeat does not", () => {
  const repeat = stripFillers("English English Premier League");
  assert.equal(repeat.text, "English Premier League");
  assert.equal(repeat.removedRepeats, 1);

  const notAdjacent = stripFillers("Premier League English Premier League");
  assert.equal(notAdjacent.text, "Premier League English Premier League");
  assert.equal(notAdjacent.removedRepeats, 0);
});

test("fillers next to each other are all removed, each counted", () => {
  const r = stripFillers("ကျွန်တော် အဲ ဟို ကျွန်တော် အဲ့ဒီနေရာက");
  // A word either side of a removed filler is not a repeat: nothing collapses it is between them.
  assert.equal(r.text, "ကျွန်တော် ကျွန်တော် အဲ့ဒီနေရာက");
  assert.equal(r.removedFillers, 2);
  assert.equal(r.removedRepeats, 0);
});

test("leading and trailing whitespace, and repeated internal spaces, are kept exactly where they were", () => {
  assert.equal(stripFillers("  hello  world  ").text, "  hello  world  ");
  assert.equal(stripFillers("a\nb").text, "a\nb");
});

test("the result always re-trims to the same words as a plain whitespace split with fillers removed", () => {
  const text = "ကျွန်တော် အဲ ဒီနေ့က အဲ ကျွန်တော်က Aesthetic Clinic ကို အဲ့ဒီလိုမျိုး";
  const r = stripFillers(text);
  assert.deepEqual(
    r.text.trim().split(/\s+/u),
    text
      .trim()
      .split(/\s+/u)
      .filter((w) => w !== "အဲ"),
  );
});

test("nothing to remove leaves the text untouched", () => {
  const r = stripFillers("ကျွန်တော် ဒီနေ့ ကောင်းတယ်");
  assert.equal(r.text, "ကျွန်တော် ဒီနေ့ ကောင်းတယ်");
  assert.equal(r.removedFillers, 0);
  assert.equal(r.removedRepeats, 0);
});

test("an empty string stays empty", () => {
  const r = stripFillers("");
  assert.equal(r.text, "");
});
