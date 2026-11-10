import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { byClipName, findClips } from "../src/clips.ts";
import { ProviderError, withRetry } from "../src/retry.ts";
import { describeMix, scriptMix } from "../src/scripts.ts";

test("script mix counts Myanmar, Latin and digits, ignoring spaces and punctuation", () => {
  // ဒီနေ့ is 5 code points (ဒ ီ န ေ ့); Myanmar digits ၉၀၀၀ count as Myanmar script.
  assert.deepEqual(scriptMix("ဒီနေ့ AI ၉၀၀၀ 60!"), { chars: 13, myanmar: 9, latin: 2, digits: 2, other: 0 });
});

test("a transcript in the wrong script shows up as OTHER", () => {
  const korean = scriptMix("저녁 8시 반에 약 먹어야 되겠네");
  assert.equal(korean.myanmar, 0);
  assert.ok(korean.other > korean.chars * 0.8);
  assert.match(describeMix(korean), /OTHER \d+%/);
});

test("the description leaves out empty categories", () => {
  assert.equal(describeMix(scriptMix("ဒီနေ့ Eurus")), "myanmar 50% · latin 50%");
  assert.equal(describeMix(scriptMix("  ")), "no text");
});

test("clip names sort naturally", () => {
  assert.deepEqual(["10.m4a", "2.m4a", "1.m4a"].sort(byClipName), ["1.m4a", "2.m4a", "10.m4a"]);
});

test("a folder yields only its audio files, in natural order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spike-clips-"));
  try {
    for (const name of ["10.m4a", "2.m4a", "1.wav", ".hidden.m4a", "1.draft.txt", "1.txt", "notes.md"]) {
      await writeFile(join(dir, name), "x");
    }
    assert.deepEqual(await findClips([dir]), ["1.wav", "2.m4a", "10.m4a"].map((n) => join(dir, n)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("only provider errors with a busy status are retried", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls++;
      throw new TypeError("fetch failed");
    }, async () => {}),
    TypeError,
  );
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls++;
      throw new ProviderError("200 but unusable");
    }, async () => {}),
    /^ProviderError: 200 but unusable$/,
  );
  assert.equal(calls, 1);
});
