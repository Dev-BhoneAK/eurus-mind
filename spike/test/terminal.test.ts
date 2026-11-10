import assert from "node:assert/strict";
import { test } from "node:test";
import { printable } from "../src/terminal.ts";

test("control characters are replaced, so model text can't drive the terminal", () => {
  assert.equal(printable("ok\u001b[2J\u0007done"), "ok [2J done");
  assert.equal(printable("line\nbreak\ttab\rreturn"), "line break tab return");
  assert.equal(printable("c1\u009bcontrol"), "c1 control");
});

test("Burmese, English and other visible text is left alone", () => {
  const text = "ဒီနေ့ ထမင်းစား ၉၀၀၀ ကုန်တယ် · Eurus Mind ✓";
  assert.equal(printable(text), text);
});
