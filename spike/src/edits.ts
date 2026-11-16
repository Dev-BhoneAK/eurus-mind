import { editDistance } from "./cer.ts";
import { findQuote } from "./quotes.ts";
import { scriptMix } from "./scripts.ts";

// A corrector proposes edits; this code decides which ones are applied. The model never gets to
// rewrite the transcript, and every edit it proposes must pass these checks.

export const EDIT_KINDS = ["spelling", "misheard", "wrong_script", "filler"] as const;
export type EditKind = (typeof EDIT_KINDS)[number];

export interface Edit {
  /** Copied from the draft; must point to exactly one place in it. */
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
  | "removes English"
  | "adds a foreign script"
  | "overlaps another edit"
  | "rewrite rejected";

export interface EditPolicy {
  /** Did the corrector hear the audio? Without it, it can only fix spelling and remove fillers. */
  listened: boolean;
  /**
   * The first pipeline's rule: no edit may change more than two English letters. Without it, a
   * corrector that listened may write a spoken English word in English letters, or replace a
   * misheard English word, but still may not remove English letters.
   */
  strictEnglish?: boolean;
  /** The first pipeline's matching: the quote must be in the draft exactly, in the same Unicode form. */
  exactQuotes?: boolean;
}

// Limits in code points. A corrector fixes words; it doesn't rewrite sentences.
export const MAX_SPAN = 60; // longest `from`, including a neighbouring word added to make it unique
export const MAX_SPELLING_CHANGE = 4; // a misspelt word differs by a few marks (သေး → သီး is 1)
export const MAX_WORD_CHANGE = 12; // a misheard word or two, or a deleted filler (ဆုံးမ → ဆောင်းပါး is 7)
// Share of the draft all edits together may change. A truly bad draft needs a heavy correction (an
// 18%-wrong clip was correctly fixed by edits totalling over 15%), so the budget is generous, and
// overflowing drops only the largest edits rather than all of them. See decision record 0001,
// follow-up of 2026-11-16: in every recorded firing the old reject-all cap blocked a good correction.
export const MAX_TOTAL_CHANGE = 0.35;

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

// True when `short` can be made by deleting characters from `long`: a pure removal.
function isDeletionOf(short: string, long: string): boolean {
  const target = [...short];
  let next = 0;
  for (const ch of long) if (next < target.length && ch === target[next]) next++;
  return next === target.length;
}

function englishReason(from: string, to: string, kind: EditKind, policy: EditPolicy): DropReason | undefined {
  const before = latinOf(from);
  const after = latinOf(to);
  const mayRespell = policy.listened && !policy.strictEnglish && (kind === "misheard" || kind === "wrong_script");
  if (!mayRespell) return editDistance(before, after) > 2 ? "changes English" : undefined;
  // Writing a heard English word in English letters, or swapping a misheard one, is a fix;
  // making English letters disappear is how a translation or a Burmese-script spelling looks.
  return before.length - after.length > 2 ? "removes English" : undefined;
}

// Checks on what an edit changes, once it is placed: `from` is the draft's own text.
function changeReason(from: string, to: string, kind: EditKind, policy: EditPolicy): DropReason | undefined {
  if (from === to) return "no change";
  if ([...from].length > MAX_SPAN) return "span too long";
  // Without the audio there is no way to know what was said, only what looks misspelt.
  if (!policy.listened && (kind === "misheard" || kind === "wrong_script")) return "needs the audio";
  if (kind === "filler" && !isDeletionOf(to, from)) return "not a deletion";
  // Content checks come before the size check, so a dropped edit reports the specific problem.
  // Amounts are trust-critical: a wrong "fix" to a number is worse than the user correcting it.
  if (digitsOf(from) !== digitsOf(to)) return "changes a number";
  const english = englishReason(from, to, kind, policy);
  if (english) return english;
  if (foreignChars(to) > foreignChars(from)) return "adds a foreign script";
  const change = editDistance([...from], [...to]);
  if (change > (kind === "spelling" ? MAX_SPELLING_CHANGE : MAX_WORD_CHANGE)) return "change too big";
  return undefined;
}

interface Placed {
  /** The edit with `from` as the draft spells it. */
  edit: Edit;
  start: number;
  end: number;
  exact: boolean;
}

function place(draft: string, edit: Edit, policy: EditPolicy): Placed | DropReason {
  if (edit.from === edit.to) return "no change";
  const found = findQuote(draft, edit.from, !policy.exactQuotes);
  if (typeof found === "string") return found;
  return { edit: { ...edit, from: draft.slice(found.start, found.end) }, start: found.start, end: found.end, exact: found.exact };
}

export function rejectReason(draft: string, edit: Edit, policy: EditPolicy): DropReason | undefined {
  const placed = place(draft, edit, policy);
  if (typeof placed === "string") return placed;
  return changeReason(placed.edit.from, placed.edit.to, placed.edit.kind, policy);
}

export interface AppliedEdits {
  text: string;
  /** Applied edits, each with `from` as the draft spells it. */
  accepted: Edit[];
  dropped: Array<{ edit: Edit; reason: DropReason }>;
  /** How many applied edits matched the draft only nearly. */
  nearMatches: number;
}

export function applyEdits(draft: string, edits: readonly Edit[], policy: EditPolicy): AppliedEdits {
  // Burmese marks can be stored in more than one order, and a model may copy them in another
  // order than the draft has; NFC makes both sides comparable.
  const nfc = (text: string): string => (policy.exactQuotes ? text : text.normalize("NFC"));
  const base = nfc(draft);
  const dropped: AppliedEdits["dropped"] = [];
  const placed: Array<Placed & { change: number }> = [];
  for (const proposed of edits) {
    const spot = place(base, { ...proposed, from: nfc(proposed.from), to: nfc(proposed.to) }, policy);
    if (typeof spot === "string") {
      dropped.push({ edit: proposed, reason: spot });
      continue;
    }
    const reason = changeReason(spot.edit.from, spot.edit.to, spot.edit.kind, policy);
    if (reason) dropped.push({ edit: proposed, reason });
    else placed.push({ ...spot, change: editDistance([...spot.edit.from], [...spot.edit.to]) });
  }

  placed.sort((a, b) => a.start - b.start);
  const kept: typeof placed = [];
  for (const candidate of placed) {
    const previous = kept.at(-1);
    if (previous && candidate.start < previous.end) dropped.push({ edit: candidate.edit, reason: "overlaps another edit" });
    else kept.push(candidate);
  }

  // Over the budget, the largest edits go first: a sweeping change is less trustworthy than a small
  // fix, and what remains must fit the budget so the model still can't rewrite the transcript.
  const budget = MAX_TOTAL_CHANGE * [...base].length;
  let totalChange = kept.reduce((sum, c) => sum + c.change, 0);
  if (totalChange > budget) {
    for (const candidate of [...kept].sort((a, b) => b.change - a.change)) {
      if (totalChange <= budget) break;
      kept.splice(kept.indexOf(candidate), 1);
      dropped.push({ edit: candidate.edit, reason: "rewrite rejected" });
      totalChange -= candidate.change;
    }
  }

  let text = "";
  let cursor = 0;
  for (const c of kept) {
    text += base.slice(cursor, c.start) + c.edit.to;
    cursor = c.end;
  }
  return { text: text + base.slice(cursor), accepted: kept.map((c) => c.edit), dropped, nearMatches: kept.filter((c) => !c.exact).length };
}
