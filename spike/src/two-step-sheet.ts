import type { CharErrorRate } from "./cer.ts";
import type { EntryDraft, Tag } from "./contract.ts";
import type { DropReason, Edit } from "./edits.ts";
import type { GeminiUsage } from "./gemini.ts";
import { describeAmounts, describeReminder } from "./scoresheet.ts";

// One clip through the two-step pipeline, written down before and after Gemini's corrections.
// "Before" is the ElevenLabs draft; "after" is that draft with the checked corrections applied.
// Gemini files both the same way, so a field that differs was changed by the corrections, or by
// Gemini filing the same words differently, which also happens.

export interface Filed {
  /** cleaned_text is the transcript that was filed. */
  entry: EntryDraft;
  /** The tags after the server's rules. */
  tags: Tag[];
  /** What the server would flag, such as a reminder time in the past. */
  notes: string[];
  ms: number;
  attempts: number;
  usage: GeminiUsage;
}

export interface Side {
  /** The ElevenLabs draft before; the corrected text after. Missing when the correction failed. */
  text?: string;
  /** Against the answer key, when the clip has one. */
  score?: CharErrorRate;
  filing?: Filed;
  filingError?: string;
  /** Audio to filed entry: ElevenLabs, the correction (after side only), then filing. */
  totalMs?: number;
}

export interface Correction {
  ms: number;
  error?: string;
  attempts?: number;
  usage?: GeminiUsage;
  proposed?: Edit[];
  /** Applied, each with `from` as the draft spells it. */
  accepted?: Edit[];
  dropped?: Array<{ edit: Edit; reason: DropReason }>;
  nearMatches?: number;
}

/** The corrected text against the user's own fixes, the differences between the draft and the answer key. */
export interface FixCheck {
  fixes: number;
  made: number;
  newErrors: number;
}

export interface TwoStepResult {
  clip: string;
  hasKey: boolean;
  scribeMs?: number;
  correction: Correction;
  fixCheck?: FixCheck;
  before: Side;
  after: Side;
  /** No correction was applied, so the after side reuses the before side's filing. */
  sameText?: boolean;
}

const pair = (name: string): [string, string] => [`${name} (before)`, `${name} (after)`];

export const TWO_STEP_HEADER = [
  "clip",
  "models",
  ...pair("transcript"),
  "gemini changes",
  ...pair("errors vs answer key"),
  ...pair("topic"),
  ...pair("tags"),
  ...pair("mood"),
  ...pair("amounts"),
  ...pair("reminder"),
  ...pair("seconds"),
  "comment",
];

const percent = (rate: number): string => `${(rate * 100).toFixed(1)}%`;

/**
 * First line: how many edits were applied and why the rest were dropped. Then one edit per line,
 * applied (✓) and dropped (✗, with the reason), so a reader can judge the checks in edits.ts too.
 */
export function describeCorrection(c: Correction): string {
  if (c.error) return `FAILED: ${c.error}`;
  const accepted = c.accepted ?? [];
  const reasons = new Map<DropReason, number>();
  for (const { reason } of c.dropped ?? []) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const dropped = [...reasons].map(([reason, n]) => `${n} ${reason}`).join(", ");
  const head = `${accepted.length} of ${c.proposed?.length ?? 0} applied${dropped ? `; dropped: ${dropped}` : ""}`;
  const applied = accepted.map((edit) => `✓ ${edit.from} → ${edit.to}`);
  const notApplied = (c.dropped ?? []).map(({ edit, reason }) => `✗ ${edit.from} → ${edit.to} (${reason})`);
  return [head, ...applied, ...notApplied].join("\n");
}

function describeErrors(r: TwoStepResult, side: Side, check?: FixCheck): string {
  if (!r.hasKey) return "no answer key";
  if (!side.score) return "";
  const { rate, errors, referenceLength } = side.score;
  const base = `${percent(rate)} (${errors} of ${referenceLength} characters)`;
  if (!check) return base;
  return `${base}; made ${check.made} of your ${check.fixes} fixes, ${check.newErrors} new ${check.newErrors === 1 ? "error" : "errors"}`;
}

export const FILED_FIELDS = ["topic", "tags", "mood", "amounts", "reminder"] as const;
export type FiledField = (typeof FILED_FIELDS)[number];

export function filedCells(filed: Filed): Record<FiledField, string> {
  const { entry } = filed;
  return {
    topic: entry.topic || "(none)",
    tags: filed.tags.join(", "),
    mood: entry.mood === null ? "(none)" : String(entry.mood),
    amounts: describeAmounts(entry),
    reminder: describeReminder(entry),
  };
}

function sideCells(side: Side): Record<FiledField, string> {
  if (side.filing) return filedCells(side.filing);
  const topic = side.filingError ? `FAILED: ${side.filingError}` : "(not filed: no transcript)";
  return { topic, tags: "", mood: "", amounts: "", reminder: "" };
}

/** The fields whose sheet cells differ between two filings; a topic differing only in case counts as the same. */
export function changedFields(before: Filed, after: Filed): FiledField[] {
  const a = filedCells(before);
  const b = filedCells(after);
  const same = (field: FiledField): boolean => (field === "topic" ? a.topic.trim().toLowerCase() === b.topic.trim().toLowerCase() : a[field] === b[field]);
  return FILED_FIELDS.filter((field) => !same(field));
}

const seconds = (side: Side): string => (side.totalMs === undefined ? "" : (side.totalMs / 1000).toFixed(1));

export function twoStepRow(r: TwoStepResult, models: string): string[] {
  const before = sideCells(r.before);
  const after = sideCells(r.after);
  return [
    r.clip,
    models,
    r.before.text ?? "",
    r.after.text ?? `FAILED: ${r.correction.error ?? "no corrected text"}`,
    describeCorrection(r.correction),
    describeErrors(r, r.before),
    describeErrors(r, r.after, r.fixCheck),
    ...FILED_FIELDS.flatMap((field) => [before[field], after[field]]),
    seconds(r.before),
    seconds(r.after),
    "",
  ];
}
