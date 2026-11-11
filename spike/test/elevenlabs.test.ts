import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
  SCRIBE_ENDPOINT,
  SCRIBE_MODEL,
  ScribeError,
  buildScribeForm,
  transcribeWithScribe,
  transcribeWithScribeRetry,
  type ScribeCall,
} from "../src/elevenlabs.ts";

const KEY = "test-key-not-real-000000";
const CALL: ScribeCall = { audio: Buffer.from("fake audio"), mimeType: "audio/m4a", extension: ".m4a" };

afterEach(() => mock.restoreAll());

function respondInTurn(...replies: Array<[number, unknown]>) {
  let call = 0;
  return mock.method(globalThis, "fetch", async () => {
    const [status, body] = replies[Math.min(call++, replies.length - 1)] ?? [500, {}];
    return new Response(JSON.stringify(body), { status });
  });
}

const OK_BODY = {
  language_code: "mya",
  language_probability: 0.97,
  text: "ဒီနေ့ Eurus Mind",
  audio_duration_secs: 12.5,
  words: [
    { text: "ဒီနေ့", type: "word", start: 0, end: 0.4, logprob: -0.1 },
    { text: " ", type: "spacing", start: 0.4, end: 0.5, logprob: null },
    { text: "Eurus", type: "word", start: 0.5, end: 0.9, logprob: null },
  ],
};

test("the form asks for clean verbatim with word timings and a neutral file name", () => {
  const form = buildScribeForm(CALL);
  assert.equal(form.get("model_id"), SCRIBE_MODEL);
  assert.equal(form.get("no_verbatim"), "true");
  assert.equal(form.get("tag_audio_events"), "false");
  assert.equal(form.get("timestamps_granularity"), "word");
  assert.equal(form.get("language_code"), null);
  const file = form.get("file");
  assert.ok(file instanceof File);
  assert.equal(file.name, "clip.m4a");
  assert.equal(file.type, "audio/m4a");
});

test("a language code is sent only when given", () => {
  assert.equal(buildScribeForm({ ...CALL, languageCode: "mya" }).get("language_code"), "mya");
});

test("keyterms go one form field each, cleaned, and only when given", () => {
  const form = buildScribeForm({ ...CALL, keyterms: ["Iraola", " Mac   Allister ", "bad<term>", "iraola"] });
  assert.deepEqual(form.getAll("keyterms"), ["Iraola", "Mac Allister", "bad term"]);
  assert.deepEqual(buildScribeForm(CALL).getAll("keyterms"), []);
});

test("the API key goes only in the header", async () => {
  const fetchMock = respondInTurn([200, OK_BODY]);
  await transcribeWithScribe(KEY, CALL);
  const [url, init] = fetchMock.mock.calls[0]?.arguments ?? [];
  assert.equal(url, SCRIBE_ENDPOINT);
  assert.ok(!String(url).includes(KEY));
  assert.equal((init?.headers as Record<string, string>)["xi-api-key"], KEY);
  assert.ok(init?.body instanceof FormData);
});

test("the response keeps text, language and per-word confidence; spacing is dropped", async () => {
  respondInTurn([200, OK_BODY]);
  assert.deepEqual(await transcribeWithScribe(KEY, CALL), {
    text: "ဒီနေ့ Eurus Mind",
    languageCode: "mya",
    languageProbability: 0.97,
    audioSeconds: 12.5,
    words: [
      { text: "ဒီနေ့", logprob: -0.1 },
      { text: "Eurus", logprob: undefined },
    ],
  });
});

test("each ElevenLabs error shape becomes a readable ScribeError", async () => {
  respondInTurn([401, { detail: { status: "invalid_api_key", message: "Invalid API key" } }]);
  await assert.rejects(transcribeWithScribe(KEY, CALL), (error: unknown) => {
    assert.ok(error instanceof ScribeError);
    assert.equal(error.httpStatus, 401);
    assert.equal(error.message, "HTTP 401: Invalid API key");
    return true;
  });
  mock.restoreAll();
  respondInTurn([422, { detail: [{ loc: ["body", "model_id"], msg: "field required", type: "missing" }] }]);
  await assert.rejects(transcribeWithScribe(KEY, CALL), /^ScribeError: HTTP 422: field required$/);
  mock.restoreAll();
  respondInTurn([500, "not json at all"]);
  await assert.rejects(transcribeWithScribe(KEY, CALL), /^ScribeError: HTTP 500$/);
});

test("a busy ElevenLabs is retried, a bad key is not", async () => {
  let fetchMock = respondInTurn([503, { detail: "busy" }], [200, OK_BODY]);
  const result = await transcribeWithScribeRetry(KEY, CALL, async () => {});
  assert.equal(result.attempts, 2);
  assert.equal(fetchMock.mock.callCount(), 2);
  mock.restoreAll();
  fetchMock = respondInTurn([401, { detail: { message: "Invalid API key" } }]);
  await assert.rejects(transcribeWithScribeRetry(KEY, CALL, async () => {}), /HTTP 401/);
  assert.equal(fetchMock.mock.callCount(), 1);
});
