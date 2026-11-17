import type { ClipBase, Comparison, RunResult, ScribeDraft, Setup } from "./compare-setups.ts";
import type { TextCheck } from "./fixes.ts";

// Totals for the comparison page and the terminal. Runs of one setup are averaged per clip, then
// the clips are added up, so "fixes made" reads as "out of all your fixes, in a typical run".

export interface Stats {
  runs: number;
  failed: number;
  /** Errors over answer-key characters, pooled over clips and runs. */
  errorRate: number | undefined;
  fixesMade: number;
  englishMade: number;
  /** Wrong spots where the draft was right, per run. */
  newErrors: number;
  /** Decoy words that appeared, over all runs. */
  decoys: number;
  medianMs: number | undefined;
}

const median = (values: readonly number[]): number | undefined => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const mean = (values: readonly number[]): number => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);

function countFixed(base: ClipBase, check: TextCheck, englishOnly: boolean): number {
  return base.set.fixes.filter((f, k) => check.fixed[k] === true && (!englishOnly || f.english)).length;
}

export function setupStats(c: Comparison, setup: Setup, clips: readonly ClipBase[] = c.clips): Stats {
  let errors = 0;
  let chars = 0;
  let fixesMade = 0;
  let englishMade = 0;
  let newErrors = 0;
  let decoys = 0;
  let runs = 0;
  let failed = 0;
  const times: number[] = [];
  for (const base of clips) {
    const results = c.results.filter((r): r is RunResult & { check: TextCheck } => r.setup === setup && r.clip === base.clip && r.check !== undefined);
    failed += c.results.filter((r) => r.setup === setup && r.clip === base.clip && r.check === undefined).length;
    runs += results.length;
    for (const r of results) {
      errors += r.check.errors;
      chars += base.set.key.chars.length;
      decoys += r.decoys?.length ?? 0;
      times.push(r.ms);
    }
    fixesMade += mean(results.map((r) => countFixed(base, r.check, false)));
    englishMade += mean(results.map((r) => countFixed(base, r.check, true)));
    newErrors += mean(results.map((r) => r.check.newErrors.length));
  }
  return { runs, failed, errorRate: chars ? errors / chars : undefined, fixesMade, englishMade, newErrors, decoys, medianMs: median(times) };
}

/** The same totals for an ElevenLabs draft on its own: the starting point, or setup D's draft. */
export function draftStats(clips: readonly ClipBase[], pick: (base: ClipBase) => ScribeDraft | undefined): Stats {
  let errors = 0;
  let chars = 0;
  let fixesMade = 0;
  let englishMade = 0;
  let newErrors = 0;
  let decoys = 0;
  let runs = 0;
  const times: number[] = [];
  for (const base of clips) {
    const draft = pick(base);
    if (!draft) continue;
    runs++;
    errors += draft.check.errors;
    chars += base.set.key.chars.length;
    fixesMade += countFixed(base, draft.check, false);
    englishMade += countFixed(base, draft.check, true);
    newErrors += draft.check.newErrors.length;
    decoys += draft.decoys.length;
    if (draft.ms !== undefined) times.push(draft.ms);
  }
  return { runs, failed: clips.length - runs, errorRate: chars ? errors / chars : undefined, fixesMade, englishMade, newErrors, decoys, medianMs: median(times) };
}

export const keytermDraftOf = (base: ClipBase): ScribeDraft | undefined =>
  base.keytermDraft && "text" in base.keytermDraft ? base.keytermDraft : undefined;

/** Per clip and setup: the lowest and highest error rate over the runs. */
export function errorRange(c: Comparison, setup: Setup, base: ClipBase): [number, number] | undefined {
  const rates = c.results
    .filter((r) => r.setup === setup && r.clip === base.clip && r.check)
    .map((r) => (r.check?.errors ?? 0) / Math.max(1, base.set.key.chars.length));
  return rates.length ? [Math.min(...rates), Math.max(...rates)] : undefined;
}
