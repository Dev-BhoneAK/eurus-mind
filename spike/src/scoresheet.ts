import type { EntryDraft } from "./contract.ts";

// One y/n mark per clip for each thing the user sees on the review screen. Tags are split in two
// because "wrong lead tag" and "right lead, wrong extra tag" are different errors with different fixes.
export const SCORE_COLUMNS = ["transcript_ok", "lead_tag_ok", "extra_tags_ok", "amounts_ok", "reminder_ok"] as const;
export const HEADER = ["clip", "model", "transcript", "topic", "tags", "amounts", "reminder", ...SCORE_COLUMNS, "comment"];

// Every score column any version of the sheet has used, so older sheets still score.
const KNOWN_SCORE_COLUMNS = ["transcript_ok", "tags_ok", "lead_tag_ok", "extra_tags_ok", "amounts_ok", "reminder_ok"];

// The model is chosen by this bar: the cheaper model ships if it gets more than 90% right.
export const PASS_MARK = 0.9;

// "bad-answer": Gemini answered, but the answer was unusable, which counts against the model.
// "no-answer": the call never got an answer (busy, network, timeout), which says nothing about accuracy.
export type Failure = "bad-answer" | "no-answer";

export interface SheetEntry {
  clip: string;
  model: string;
  draft?: EntryDraft | undefined;
  tags?: readonly string[] | undefined;
  error?: string | undefined;
  failure?: Failure | undefined;
}

export function describeAmounts(draft: EntryDraft): string {
  if (draft.expenses.length === 0) return "(none)";
  return draft.expenses.map((e) => `${e.amount} ${e.currency ?? "(no currency)"} ${e.label}`).join("; ");
}

export function describeReminder(draft: EntryDraft): string {
  const r = draft.reminder;
  return r ? `${r.title} | ${r.fire_at_local} | ${r.repeat} | confidence ${r.confidence}` : "(none)";
}

export function sheetRow(entry: SheetEntry): string[] {
  const { clip, model, draft } = entry;
  const error = entry.error ?? "unknown error";
  const marks = (mark: string): string[] => SCORE_COLUMNS.map(() => mark);
  if (!draft && entry.failure === "no-answer") {
    // Left unmarked so it isn't scored: re-run the clip once the provider recovers.
    return [clip, model, `NOT SCORED (no answer from Gemini), re-run this clip: ${error}`, "", "", "", "", ...marks(""), ""];
  }
  // The model answered but got nothing usable right, so it is marked wrong up front.
  if (!draft) return [clip, model, `FAILED: ${error}`, "", "", "", "", ...marks("n"), ""];
  const tags = (entry.tags ?? draft.tags).join(", ");
  return [clip, model, draft.cleaned_text, draft.topic, tags, describeAmounts(draft), describeReminder(draft), ...marks(""), ""];
}

// Transcripts come from speech, so a cell could start with "=" and run as a formula in a
// spreadsheet. A leading apostrophe keeps it as text.
function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

// Every field is quoted. The BOM makes Excel read the file as UTF-8, which Burmese needs.
export function toCsv(rows: readonly (readonly string[])[]): string {
  const lines = rows.map((row) => row.map((v) => `"${neutralizeFormula(v).replaceAll('"', '""')}"`).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.startsWith("﻿") ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export type Mark = "right" | "wrong" | "unmarked";

export function readMark(value: string | undefined): Mark {
  const v = (value ?? "").trim().toLowerCase();
  if (["y", "yes", "1", "true", "✓", "✔"].includes(v)) return "right";
  if (["n", "no", "0", "false", "x", "✗", "✘"].includes(v)) return "wrong";
  return "unmarked";
}

export interface ColumnScore {
  name: string;
  right: number;
  wrong: number;
}

export interface SheetScore {
  clips: number;
  columns: ColumnScore[];
  right: number;
  wrong: number;
  unmarked: number;
}

export function scoreSheet(rows: readonly (readonly string[])[]): SheetScore {
  const [header = [], ...data] = rows;
  const present = KNOWN_SCORE_COLUMNS.flatMap((name) => {
    const index = header.indexOf(name);
    return index === -1 ? [] : [{ name, index }];
  });
  if (present.length === 0) throw new Error(`the sheet has no score columns (expected ${SCORE_COLUMNS.join(", ")})`);

  const clips = data.filter((row) => row.some((cell) => cell.trim() !== ""));
  const score: SheetScore = { clips: clips.length, columns: [], right: 0, wrong: 0, unmarked: 0 };
  for (const { name, index } of present) {
    const column: ColumnScore = { name, right: 0, wrong: 0 };
    for (const row of clips) {
      const mark = readMark(row[index]);
      if (mark === "unmarked") score.unmarked++;
      else {
        column[mark]++;
        score[mark]++;
      }
    }
    score.columns.push(column);
  }
  return score;
}
