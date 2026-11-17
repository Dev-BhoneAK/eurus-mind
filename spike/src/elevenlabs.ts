import { z } from "zod";
import { ProviderError, withRetry } from "./retry.ts";
import { cleanTerms } from "./vocabulary.ts";

// ElevenLabs Scribe, speech to text (elevenlabs.io/docs/api-reference/speech-to-text/convert).
export const SCRIBE_ENDPOINT = "https://api.elevenlabs.io/v1/speech-to-text";
// A fixed model id, so runs stay comparable.
export const SCRIBE_MODEL = "scribe_v2";
const TIMEOUT_MS = 120_000;

export class ScribeError extends ProviderError {
  constructor(message: string, httpStatus?: number) {
    super(message, httpStatus);
    this.name = "ScribeError";
  }
}

export interface ScribeCall {
  audio: Buffer;
  mimeType: string;
  /** Extension of the original file, such as ".m4a". */
  extension: string;
  /** ISO 639-1 or 639-3 code such as "mya"; leave out to let Scribe detect the language. */
  languageCode?: string | undefined;
  /** Words to bias recognition toward, such as names and English terms. ElevenLabs charges 20% more. */
  keyterms?: readonly string[] | undefined;
}

export interface ScribeWord {
  text: string;
  logprob: number | undefined;
}

export interface ScribeResult {
  text: string;
  languageCode: string | undefined;
  languageProbability: number | undefined;
  audioSeconds: number | undefined;
  /** Kept for later: per-word confidence is what lets the app highlight words to check. */
  words: ScribeWord[];
}

export function buildScribeForm(call: ScribeCall): FormData {
  const form = new FormData();
  form.append("model_id", SCRIBE_MODEL);
  // A neutral file name: the real one can say what the recording is about.
  form.append("file", new Blob([new Uint8Array(call.audio)], { type: call.mimeType }), `clip${call.extension}`);
  // Clean verbatim, as chosen for the diary: no fillers, false starts or non-speech sounds.
  form.append("no_verbatim", "true");
  form.append("tag_audio_events", "false");
  form.append("timestamps_granularity", "word");
  if (call.languageCode) form.append("language_code", call.languageCode);
  // A list field goes as one form field per item, the multipart convention for lists.
  for (const term of cleanTerms(call.keyterms ?? [])) form.append("keyterms", term);
  return form;
}

const ScribeResponseSchema = z.object({
  text: z.string(),
  language_code: z.string().nullish(),
  language_probability: z.number().nullish(),
  audio_duration_secs: z.number().nullish(),
  words: z.array(z.object({ text: z.string(), type: z.string(), logprob: z.number().nullish() })).nullish(),
});

// ElevenLabs reports errors as { detail: "..." }, { detail: { message } } or, for validation, { detail: [{ msg }] }.
const ErrorBodySchema = z.object({
  detail: z.union([z.string(), z.object({ message: z.string() }), z.array(z.object({ msg: z.string() }))]),
});

function describeErrorBody(body: unknown): string {
  const parsed = ErrorBodySchema.safeParse(body);
  if (!parsed.success) return "";
  const { detail } = parsed.data;
  const message = typeof detail === "string" ? detail : Array.isArray(detail) ? detail.map((d) => d.msg).join("; ") : detail.message;
  return `: ${message.slice(0, 500)}`;
}

export async function transcribeWithScribe(apiKey: string, call: ScribeCall): Promise<ScribeResult> {
  const response = await fetch(SCRIBE_ENDPOINT, {
    method: "POST",
    // The key goes in a header, never the URL, so it can't leak through a logged URL.
    // No content-type here: fetch sets the multipart boundary itself.
    headers: { "xi-api-key": apiKey },
    body: buildScribeForm(call),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new ScribeError(`HTTP ${response.status}${describeErrorBody(body)}`, response.status);

  const parsed = ScribeResponseSchema.safeParse(body);
  if (!parsed.success) throw new ScribeError(`unexpected response shape:\n${z.prettifyError(parsed.error)}`);
  const data = parsed.data;
  return {
    text: data.text,
    languageCode: data.language_code ?? undefined,
    languageProbability: data.language_probability ?? undefined,
    audioSeconds: data.audio_duration_secs ?? undefined,
    words: (data.words ?? []).filter((w) => w.type === "word").map((w) => ({ text: w.text, logprob: w.logprob ?? undefined })),
  };
}

export async function transcribeWithScribeRetry(
  apiKey: string,
  call: ScribeCall,
  sleep?: (ms: number) => Promise<void>,
): Promise<ScribeResult & { attempts: number }> {
  const { value, attempts } = await withRetry(() => transcribeWithScribe(apiKey, call), sleep);
  return { ...value, attempts };
}
