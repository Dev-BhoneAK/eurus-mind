import { editDistance } from "./cer.ts";
import { scriptMix } from "./scripts.ts";

// A corrector proposes edits; this code decides which ones are applied. The model never gets to
// rewrite the transcript, and every edit it proposes must pass these checks.

export const EDIT_KINDS = ["spelling", "misheard", "wrong_script", "filler"] as const;
export type EditKind = (typeof EDIT_KINDS)[number];

export interface Edit {
  /** Copied exactly from the draft; must appear there exactly once. */
  from: string;
  to: string;
  kind: EditKind;
}

export type DropReason =
  | "no change"
  | "not found"
  | "appears more than once"
  | "span too long"
  | "needs the audio"
  | "not a deletion"
  | "change too big"
  | "changes a number"
  | "changes English"
  | "adds a foreign script"
  | "overlaps another edit"
  | "rewrite rejected";

export interface EditPolicy {
  /** Did the corrector hear the audio? Without it, it can only fix spelling and remove fillers. */
  listened: boolean;
}

// Limits in code points. A corrector fixes words; it doesn't rewrite sentences.
export const MAX_SPAN = 60; // longest `from`, including a neighbouring word added to make it unique
export const MAX_SPELLING_CHANGE = 4; // a misspelt word differs by a few marks (သေး → သီး is 1)
export const MAX_WORD_CHANGE = 12; // a misheard word or two, or a deleted filler (ဆုံးမ → ဆောင်းပါး is 7)
export const MAX_TOTAL_CHANGE = 0.15; // share of the draft; beyond it the model rewrote rather than corrected

const ZERO_WIDTH = /[​-‍⁠﻿]/gu;

function digitsOf(text: string): string {
  return [...text]
    .flatMap((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp >= 0x1040 && cp <= 0x1049) return [String(cp - 0x1040)];
      return /[0-9]/.test(ch) ? [ch] : [];
    })
    .join("");
}

const latinOf = (text: string): string[] => [...(text.match(/[A-Za-z]/g) ?? []).join("").toLowerCase()];
const foreignChars = (text: string): number => scriptMix(text.replace(ZERO_WIDTH, "")).other;

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) count++;
  return count;
}

// True when `short` can be made by deleting characters from `long`: a pure removal.
function isDeletionOf(short: string, long: string): boolean {
  const target = [...short];
  let next = 0;
  for (const ch of long) if (next < target.length && ch === target[next]) next++;
  return next === target.length;
}

export function rejectReason(draft: string, edit: Edit, policy: EditPolicy): DropReason | undefined {
  const { from, to, kind } = edit;
  if (from === to) return "no change";
  if (from.trim() === "") return "not found";
  const occurrences = countOccurrences(draft, from);
  if (occurrences === 0) return "not found";
  if (occurrences > 1) return "appears more than once";
  if ([...from].length > MAX_SPAN) return "span too long";
  // Without the audio there is no way to know what was said, only what looks misspelt.
  if (!policy.listened && (kind === "misheard" || kind === "wrong_script")) return "needs the audio";
  if (kind === "filler" && !isDeletionOf(to, from)) return "not a deletion";
  // Content checks come before the size check, so a dropped edit reports the specific problem.
  // Amounts are trust-critical: a wrong "fix" to a number is worse than the user correcting it.
  if (digitsOf(from) !== digitsOf(to)) return "changes a number";
  if (editDistance(latinOf(from), latinOf(to)) > 2) return "changes English";
  if (foreignChars(to) > foreignChars(from)) return "adds a foreign script";
  const change = editDistance([...from], [...to]);
  if (change > (kind === "spelling" ? MAX_SPELLING_CHANGE : MAX_WORD_CHANGE)) return "change too big";
  return undefined;
}

export interface AppliedEdits {
  text: string;
  accepted: Edit[];
  dropped: Array<{ edit: Edit; reason: DropReason }>;
}

export function applyEdits(draft: string, edits: readonly Edit[], policy: EditPolicy): AppliedEdits {
  const dropped: AppliedEdits["dropped"] = [];
  const located: Array<{ edit: Edit; start: number; end: number; change: number }> = [];
  for (const edit of edits) {
    const reason = rejectReason(draft, edit, policy);
    if (reason) dropped.push({ edit, reason });
    else {
      const start = draft.indexOf(edit.from);
      located.push({ edit, start, end: start + edit.from.length, change: editDistance([...edit.from], [...edit.to]) });
    }
  }

  located.sort((a, b) => a.start - b.start);
  const kept: typeof located = [];
  for (const candidate of located) {
    const previous = kept.at(-1);
    if (previous && candidate.start < previous.end) dropped.push({ edit: candidate.edit, reason: "overlaps another edit" });
    else kept.push(candidate);
  }

  // Each edit may be small and still add up to a rewrite. Then none of them are trusted.
  const totalChange = kept.reduce((sum, c) => sum + c.change, 0);
  if (totalChange > MAX_TOTAL_CHANGE * [...draft].length) {
    const rejected = kept.map((c) => ({ edit: c.edit, reason: "rewrite rejected" as const }));
    return { text: draft, accepted: [], dropped: [...dropped, ...rejected] };
  }

  let text = "";
  let cursor = 0;
  for (const c of kept) {
    text += draft.slice(cursor, c.start) + c.edit.to;
    cursor = c.end;
  }
  return { text: text + draft.slice(cursor), accepted: kept.map((c) => c.edit), dropped };
}
