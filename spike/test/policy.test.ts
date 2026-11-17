import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CORRECTION_MODES,
  type ConfidenceWord,
  PipelinePolicySchema,
  decideCorrection,
  defaultPolicy,
  lowConfidenceShare,
  resolvePolicy,
} from "../src/policy.ts";

const sure: ConfidenceWord = { logprob: -0.01 };
const unsure: ConfidenceWord = { logprob: -1.2 };
const unknown: ConfidenceWord = { logprob: undefined };
const words = (sureCount: number, unsureCount: number): ConfidenceWord[] => [
  ...Array.from({ length: sureCount }, () => sure),
  ...Array.from({ length: unsureCount }, () => unsure),
];

const correctionWith = (change: Partial<ReturnType<typeof defaultPolicy>["correction"]>) => ({ ...defaultPolicy().correction, ...change });
const gated = correctionWith({ mode: "confidence_gated", gate: { low_logprob: -0.3, max_low_share: 0.1 } });

test("the built-in settings are valid and are the decided flow", () => {
  const policy = defaultPolicy();
  assert.ok(PipelinePolicySchema.safeParse(policy).success);
  assert.equal(policy.speech.model, "scribe_v3");
  assert.equal(policy.cleanup.strip_fillers, true);
  assert.equal(policy.correction.mode, "confidence_gated");
  assert.equal(policy.correction.timeout_ms, 90_000);
});

test("each call gets its own copy of the built-in settings", () => {
  const first = defaultPolicy();
  first.correction.mode = "off";
  first.correction.gate.max_low_share = 1;
  assert.equal(defaultPolicy().correction.mode, "confidence_gated");
  assert.equal(defaultPolicy().correction.gate.max_low_share, 0.02);
});

test("nothing stored means the built-in settings, with nothing to report", () => {
  for (const nothing of [undefined, null]) {
    const resolved = resolvePolicy(nothing);
    assert.equal(resolved.source, "default");
    assert.deepEqual(resolved.problems, []);
    assert.deepEqual(resolved.policy, defaultPolicy());
  }
});

test("valid stored settings are used as they are, for every correction mode", () => {
  for (const mode of CORRECTION_MODES) {
    const stored = { ...defaultPolicy(), correction: correctionWith({ mode }) };
    // Through JSON, as a database row arrives.
    const resolved = resolvePolicy(JSON.parse(JSON.stringify(stored)));
    assert.equal(resolved.source, "stored", mode);
    assert.deepEqual(resolved.policy, stored, mode);
    assert.deepEqual(resolved.problems, []);
  }
});

test("a misspelled mode falls back to the built-in settings and says where the mistake is", () => {
  const stored = { ...defaultPolicy(), correction: { ...defaultPolicy().correction, mode: "allways" } };
  const resolved = resolvePolicy(stored);
  assert.equal(resolved.source, "default");
  assert.deepEqual(resolved.policy, defaultPolicy());
  assert.equal(resolved.problems.length, 1);
  assert.match(resolved.problems[0] ?? "", /^correction\.mode: /);
});

test("an extra key is refused at every level, even when every real key is present and valid", () => {
  const base = defaultPolicy();
  const cases: [string, unknown][] = [
    ["(settings)", { ...base, is_pro: true }],
    ["speech", { ...base, speech: { ...base.speech, extra: 1 } }],
    ["cleanup", { ...base, cleanup: { ...base.cleanup, extra: 1 } }],
    ["correction", { ...base, correction: { ...base.correction, mod: "off" } }],
    ["correction.gate", { ...base, correction: { ...base.correction, gate: { ...base.correction.gate, extra: 1 } } }],
    ["filing", { ...base, filing: { ...base.filing, extra: 1 } }],
  ];
  for (const [path, stored] of cases) {
    const resolved = resolvePolicy(stored);
    assert.equal(resolved.source, "default", path);
    assert.deepEqual(resolved.problems, [`${path}: unrecognized_keys`]);
    assert.deepEqual(resolved.policy, defaultPolicy(), path);
  }
});

test("a missing key is refused", () => {
  const { mode: _mode, ...withoutMode } = defaultPolicy().correction;
  const resolved = resolvePolicy({ ...defaultPolicy(), correction: withoutMode });
  assert.equal(resolved.source, "default");
  assert.equal(resolved.policy.correction.mode, "confidence_gated");
});

test("out-of-range numbers and wrong shapes are refused", () => {
  const withGate = (gate: { low_logprob: number; max_low_share: number }) => ({ ...defaultPolicy(), correction: correctionWith({ gate }) });
  assert.equal(resolvePolicy(withGate({ low_logprob: -0.3, max_low_share: 1.5 })).source, "default");
  assert.equal(resolvePolicy(withGate({ low_logprob: -0.3, max_low_share: -0.1 })).source, "default");
  assert.equal(resolvePolicy(withGate({ low_logprob: 0.5, max_low_share: 0.02 })).source, "default");
  assert.equal(resolvePolicy({ ...defaultPolicy(), correction: correctionWith({ timeout_ms: 10 * 60_000 }) }).source, "default");
  assert.equal(resolvePolicy({ ...defaultPolicy(), correction: correctionWith({ model: "gemini 3.8/flash" }) }).source, "default");
  for (const wrong of ["confidence_gated", 42, [], {}, { correction: { mode: "off" } }]) {
    const resolved = resolvePolicy(wrong);
    assert.equal(resolved.source, "default", JSON.stringify(wrong));
    assert.ok(resolved.problems.length > 0, JSON.stringify(wrong));
  }
});

test("a refusal reports the place and the rule, never anything that was stored", () => {
  const marker = "PRIVATE pasted by mistake";
  const base = defaultPolicy();
  const asModel = resolvePolicy({ ...base, correction: correctionWith({ model: marker }) });
  assert.deepEqual(asModel.problems, ["correction.model: invalid_format"]);

  // The same text as a mode, and as the name of a key that should not be there.
  const asMode = resolvePolicy({ ...base, correction: { ...base.correction, mode: marker } });
  const asKey = resolvePolicy({ ...base, [marker]: 1 });
  for (const resolved of [asModel, asMode, asKey]) {
    assert.equal(resolved.source, "default");
    assert.ok(resolved.problems.length > 0);
    assert.ok(!resolved.problems.join("\n").includes("PRIVATE"), resolved.problems.join("; "));
  }
});

test("a moving model alias is refused, since it would change the model with no test", () => {
  for (const model of ["gemini-flash-latest", "scribe_LATEST"]) {
    const resolved = resolvePolicy({ ...defaultPolicy(), correction: correctionWith({ model }) });
    assert.equal(resolved.source, "default", model);
    assert.deepEqual(resolved.problems, ["correction.model: custom"]);
  }
});

test("stored keys that name object internals cannot change the settings that run", () => {
  const hostile = JSON.parse(`{"__proto__":{"mode":"off"},"constructor":{"prototype":{"mode":"off"}}}`) as Record<string, unknown>;
  const resolved = resolvePolicy({ ...defaultPolicy(), ...hostile });
  assert.equal(resolved.policy.correction.mode, "confidence_gated");
  assert.equal(({} as Record<string, unknown>)["mode"], undefined);
});

test("the unsure share is unsure words over all words", () => {
  assert.equal(lowConfidenceShare(words(3, 1), -0.3), 0.25);
  assert.equal(lowConfidenceShare(words(4, 0), -0.3), 0);
  assert.equal(lowConfidenceShare(words(0, 4), -0.3), 1);
});

test("a word exactly at the bar is trusted, just under it is not", () => {
  assert.equal(lowConfidenceShare([{ logprob: -0.3 }], -0.3), 0);
  assert.equal(lowConfidenceShare([{ logprob: -0.3001 }], -0.3), 1);
});

// What a draft read back from storage can hold where the type promises a number or undefined.
const fromStorage = (logprob: unknown): ConfidenceWord => ({ logprob }) as ConfidenceWord;
const UNUSABLE = [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "-0.01"];

test("a word with no usable confidence value counts as unsure", () => {
  for (const value of UNUSABLE) {
    assert.equal(lowConfidenceShare([sure, sure, sure, fromStorage(value)], -0.3), 0.25, String(value));
  }
});

test("with nothing to measure the share is null, not zero", () => {
  assert.equal(lowConfidenceShare([], -0.3), null);
  for (const value of UNUSABLE) {
    assert.equal(lowConfidenceShare([fromStorage(value), fromStorage(value)], -0.3), null, String(value));
  }
});

test("the limit is met exactly for a share that is not a round binary fraction", () => {
  const atSevenPercent = correctionWith({ mode: "confidence_gated", gate: { low_logprob: -0.3, max_low_share: 0.07 } });
  assert.equal(decideCorrection(atSevenPercent, { text: "စာသား", words: words(93, 7) }).run, false);
  assert.equal(decideCorrection(atSevenPercent, { text: "စာသား", words: words(92, 8) }).run, true);
});

test("mode off never corrects, however unsure the speech model was", () => {
  const decision = decideCorrection(correctionWith({ mode: "off" }), { text: "စာသား", words: words(0, 10) });
  assert.deepEqual(decision, { run: false, reason: "mode_off", low_share: 1 });
});

test("mode always corrects, however confident the speech model was", () => {
  const decision = decideCorrection(correctionWith({ mode: "always" }), { text: "စာသား", words: words(10, 0) });
  assert.deepEqual(decision, { run: true, reason: "mode_always", low_share: 0 });
});

test("gated mode corrects a recording with too many unsure words", () => {
  const decision = decideCorrection(gated, { text: "စာသား", words: words(8, 2) });
  assert.deepEqual(decision, { run: true, reason: "low_confidence", low_share: 0.2 });
});

test("gated mode skips a confident recording, and the limit itself still counts as confident", () => {
  assert.deepEqual(decideCorrection(gated, { text: "စာသား", words: words(19, 1) }), { run: false, reason: "high_confidence", low_share: 0.05 });
  assert.deepEqual(decideCorrection(gated, { text: "စာသား", words: words(9, 1) }), { run: false, reason: "high_confidence", low_share: 0.1 });
  assert.equal(decideCorrection(gated, { text: "စာသား", words: words(89, 11) }).run, true);
});

test("gated mode corrects when confidence cannot be measured", () => {
  assert.deepEqual(decideCorrection(gated, { text: "စာသား", words: [] }), { run: true, reason: "no_confidence_data", low_share: null });
  assert.deepEqual(decideCorrection(gated, { text: "စာသား", words: [unknown, unknown] }), {
    run: true,
    reason: "no_confidence_data",
    low_share: null,
  });
});

test("off and always do not depend on confidence being measurable", () => {
  const draft = { text: "စာသား", words: [unknown, unknown] };
  assert.deepEqual(decideCorrection(correctionWith({ mode: "off" }), draft), { run: false, reason: "mode_off", low_share: null });
  assert.deepEqual(decideCorrection(correctionWith({ mode: "always" }), draft), { run: true, reason: "mode_always", low_share: null });
});

test("a limit of zero skips only a recording with no unsure word at all", () => {
  const strict = correctionWith({ mode: "confidence_gated", gate: { low_logprob: -0.3, max_low_share: 0 } });
  assert.equal(decideCorrection(strict, { text: "စာသား", words: words(50, 0) }).run, false);
  assert.equal(decideCorrection(strict, { text: "စာသား", words: words(50, 1) }).run, true);
});

test("an empty transcript is never corrected, in any mode", () => {
  for (const mode of CORRECTION_MODES) {
    for (const text of ["", "  \n "]) {
      const decision = decideCorrection(correctionWith({ mode }), { text, words: [] });
      assert.equal(decision.run, false, mode);
      assert.equal(decision.reason, "empty_transcript", mode);
    }
  }
});

test("the share is reported in every mode, so the gate can be judged before it is switched on", () => {
  for (const mode of CORRECTION_MODES) {
    assert.equal(decideCorrection(correctionWith({ mode }), { text: "စာသား", words: words(3, 1) }).low_share, 0.25, mode);
  }
});
