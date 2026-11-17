import { z } from "zod";
import { FILING_RESPONSE_SCHEMA, FilingSchema, type Filing } from "./contract.ts";
import { postInteraction, type GeminiUsage } from "./gemini.ts";
import { FILING_INSTRUCTION, buildContextText, type CallContext } from "./prompt.ts";
import { ProviderError, withRetry } from "./retry.ts";

// Step two of the two-step pipeline: Gemini files a finished transcript (topic, tags, mood, amounts,
// reminder). It reads the text alone, so filing the draft and the corrected text shows what the
// corrections change downstream.

export interface FilingCall {
  model: string;
  transcript: string;
  context: CallContext;
  /** How long to wait for Gemini; leave out for gemini.ts's default. */
  timeoutMs?: number | undefined;
  /** Gemini's thinking level, such as "low"; leave out for the model's default. Thinking is billed as output. */
  thinkingLevel?: string | undefined;
}

export function buildFilingBody(call: FilingCall): Record<string, unknown> {
  // The transcript is data inside tags; a closing tag inside it would end the data early.
  const transcript = call.transcript.replaceAll("</transcript>", "</ transcript>");
  return {
    model: call.model,
    system_instruction: FILING_INSTRUCTION,
    input: [{ type: "text", text: `Transcript:\n<transcript>\n${transcript}\n</transcript>\n${buildContextText(call.context)}` }],
    response_format: { type: "text", mime_type: "application/json", schema: FILING_RESPONSE_SCHEMA },
    // Diary text is private: don't keep the interaction on Google's side.
    store: false,
    ...(call.thinkingLevel ? { generation_config: { thinking_level: call.thinkingLevel } } : {}),
  };
}

export interface FilingResult {
  filing: Filing;
  usage: GeminiUsage;
  attempts: number;
}

export async function requestFiling(apiKey: string, call: FilingCall, sleep?: (ms: number) => Promise<void>): Promise<FilingResult> {
  const { value, attempts } = await withRetry(() => postInteraction(apiKey, buildFilingBody(call), call.timeoutMs), sleep);
  let json: unknown;
  try {
    json = JSON.parse(value.text);
  } catch {
    throw new ProviderError("the filer returned text that is not JSON");
  }
  const parsed = FilingSchema.safeParse(json);
  if (!parsed.success) throw new ProviderError(`the filing breaks the contract:\n${z.prettifyError(parsed.error)}`);
  return { filing: parsed.data, usage: value.usage, attempts };
}
