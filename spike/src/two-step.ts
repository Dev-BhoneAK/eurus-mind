import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SUPPORTED_EXTENSIONS, mimeTypeFor } from "./audio.ts";
import { characterErrorRate } from "./cer.ts";
import { answerKeyPathFor, findClips } from "./clips.ts";
import { SETUP_CONFIG } from "./compare-setups.ts";
import { requestCorrections } from "./correction.ts";
import { applyEdits } from "./edits.ts";
import { SCRIBE_MODEL } from "./elevenlabs.ts";
import { requestFiling } from "./filing.ts";
import { checkText, findFixes } from "./fixes.ts";
import { pool } from "./pool.ts";
import { reviewDraft } from "./rules.ts";
import { loadScribeCache } from "./scribe-cache.ts";
import { toCsv } from "./scoresheet.ts";
import { printable } from "./terminal.ts";
import { localNow } from "./time.ts";
import { FILED_FIELDS, TWO_STEP_HEADER, changedFields, twoStepRow, type Correction, type FiledField, type Side, type TwoStepResult } from "./two-step-sheet.ts";
import { parseTermList } from "./vocabulary.ts";

const SPIKE_DIR = resolve(import.meta.dirname, "..");
const OUT_DIR = join(SPIKE_DIR, "out");
const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_WORD_LIST = join(SPIKE_DIR, "clips", "vocabulary.txt");
const LANGUAGE = "Burmese";
// The correction setup that did best in npm run compare: prompt v2, Gemini listens and gets the word list.
const SETUP = SETUP_CONFIG.C;
// Thinking is billed as output, so it is most of the cost. Which levels a model accepts varies
// (gemini-3.8-flash rejects minimal); the API says so if a level is wrong.
const THINKING_LEVELS = ["minimal", "low", "medium", "high"] as const;

const HELP = `Usage: npm run two-step -- [options] [clip or folder ...]

Runs the two-step pipeline on every clip that has an ElevenLabs draft from npm run transcribe:
  before  the ElevenLabs draft
  after   the draft with Gemini's corrections applied (setup C of npm run compare: Gemini
          listens to the audio and gets the word list; edits.ts checks every edit)
Gemini then files each transcript from the text alone (topic, tags, mood, amounts, reminder),
so the sheet has every field before and after the corrections, side by side. Clips with an
answer key (<clip>.txt) also get error rates. Prints no transcripts; the sheet and the full
results go to spike/out/, which git ignores. Default folder: spike/clips.

  --model <id>       Gemini model for correcting and filing (default ${DEFAULT_MODEL})
  --correct-thinking <level>  thinking level for the correction: ${THINKING_LEVELS.join(", ")} (default: the model's)
  --file-thinking <level>     thinking level for the filing (default: the model's)
  --words <file>     word list for the corrector (default spike/clips/vocabulary.txt)
  --tz <zone>        timezone for reminders (default: this computer's)
  --concurrency <n>  clips at a time (default 4)
  --timeout <s>      seconds to wait for one Gemini call (default 240; slowness is a result too)
`;

interface Options {
  model: string;
  correctThinking: string | undefined;
  fileThinking: string | undefined;
  words: string;
  timezone: string;
  concurrency: number;
  timeoutMs: number;
  targets: string[];
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readOptions(): Options {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        model: { type: "string", default: DEFAULT_MODEL },
        "correct-thinking": { type: "string" },
        "file-thinking": { type: "string" },
        words: { type: "string", default: DEFAULT_WORD_LIST },
        tz: { type: "string" },
        concurrency: { type: "string", default: "4" },
        timeout: { type: "string", default: "240" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(HELP);
      process.exit(0);
    }
    const timezone = values.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      localNow(new Date(), timezone);
    } catch {
      fail(`Unknown timezone: ${timezone}`);
    }
    const concurrency = Number(values.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) fail("--concurrency must be a whole number from 1 to 8");
    const timeout = Number(values.timeout);
    if (!Number.isFinite(timeout) || timeout < 10 || timeout > 600) fail("--timeout must be from 10 to 600 seconds");
    for (const level of [values["correct-thinking"], values["file-thinking"]]) {
      if (level !== undefined && !(THINKING_LEVELS as readonly string[]).includes(level)) fail(`thinking level must be one of ${THINKING_LEVELS.join(", ")}`);
    }
    return {
      model: values.model,
      correctThinking: values["correct-thinking"],
      fileThinking: values["file-thinking"],
      words: values.words,
      timezone,
      concurrency,
      timeoutMs: Math.round(timeout * 1000),
      targets: positionals.length > 0 ? positionals : [join(SPIKE_DIR, "clips")],
    };
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
const elapsedSince = (started: number): number => Math.round(performance.now() - started);
const pct = (rate: number): string => `${(rate * 100).toFixed(1)}%`;
const secs = (ms: number | undefined): string => (ms === undefined ? "?" : `${(ms / 1000).toFixed(0)} s`);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function median(values: readonly number[]): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return undefined;
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Sums step times; unknown when any step's time is unknown. */
function total(...parts: Array<number | undefined>): number | undefined {
  return parts.some((part) => part === undefined) ? undefined : sum(parts.map((part) => part ?? 0));
}

const options = readOptions();
const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
if (!geminiKey) fail("GEMINI_API_KEY is not set. Put GEMINI_API_KEY=<key> in .env at the project root.");

interface ClipInput {
  clip: string;
  audio: Buffer;
  mimeType: string;
  /** The ElevenLabs draft, NFC as in npm run compare (it looks the same). */
  draft: string;
  scribeMs: number | undefined;
  key: string | undefined;
}

const cache = await loadScribeCache(OUT_DIR);
const clipPaths = await findClips(options.targets);
if (clipPaths.length === 0) fail(`No audio clips found in ${options.targets.join(", ")}.\nSupported formats: ${SUPPORTED_EXTENSIONS.join(" ")}`);

const inputs: ClipInput[] = [];
const skipped: string[] = [];
for (const path of clipPaths) {
  const clip = basename(path);
  const cached = cache.get(clip);
  if (cached === undefined) {
    skipped.push(clip);
    continue;
  }
  inputs.push({
    clip,
    audio: await readFile(path),
    mimeType: mimeTypeFor(path) ?? "application/octet-stream",
    draft: cached.text.normalize("NFC"),
    scribeMs: cached.ms,
    key: await readFile(answerKeyPathFor(path), "utf8").catch(() => undefined),
  });
}
if (inputs.length === 0) fail("No clip has an ElevenLabs draft in spike/out. Run npm run transcribe first.");

const wordList = parseTermList(await readFile(options.words, "utf8").catch(() => fail(`No word list at ${options.words}.`)));
// One clock for the whole run, so both sides work out a reminder from the same time.
const now = new Date();
const context = { now, timezone: options.timezone, languageHint: LANGUAGE };

async function fileText(text: string): Promise<Pick<Side, "filing" | "filingError">> {
  const started = performance.now();
  try {
    const { filing, usage, attempts } = await requestFiling(geminiKey, {
      model: options.model,
      transcript: text,
      context,
      timeoutMs: options.timeoutMs,
      thinkingLevel: options.fileThinking,
    });
    const entry = { cleaned_text: text, ...filing };
    const review = reviewDraft(entry, { now, timezone: options.timezone });
    return { filing: { entry, tags: review.tags, notes: review.notes, ms: elapsedSince(started), attempts, usage } };
  } catch (error) {
    return { filingError: errorMessage(error) };
  }
}

async function correct(input: ClipInput): Promise<{ correction: Correction; text?: string }> {
  const started = performance.now();
  try {
    const result = await requestCorrections(geminiKey, {
      model: options.model,
      draft: input.draft,
      audio: { data: input.audio, mimeType: input.mimeType },
      languageHint: LANGUAGE,
      instructions: SETUP.instructions,
      vocabulary: wordList,
      timeoutMs: options.timeoutMs,
      thinkingLevel: options.correctThinking,
    });
    const applied = applyEdits(input.draft, result.edits, { listened: true, ...SETUP.policy });
    const correction: Correction = {
      ms: elapsedSince(started),
      attempts: result.attempts,
      usage: result.usage,
      proposed: result.edits,
      accepted: applied.accepted,
      dropped: applied.dropped,
      nearMatches: applied.nearMatches,
    };
    return { correction, text: applied.text };
  } catch (error) {
    return { correction: { ms: elapsedSince(started), error: errorMessage(error) } };
  }
}

async function runClip(input: ClipInput): Promise<TwoStepResult> {
  // Filing the draft doesn't wait for the corrections; only the after side does.
  const [beforeFiling, { correction, text }] = await Promise.all([fileText(input.draft), correct(input)]);
  const before: Side = { text: input.draft, ...beforeFiling, totalMs: total(input.scribeMs, beforeFiling.filing?.ms) };
  const result: TwoStepResult = { clip: input.clip, hasKey: input.key !== undefined, correction, before, after: {} };
  if (input.scribeMs !== undefined) result.scribeMs = input.scribeMs;

  if (text !== undefined) {
    // Unchanged text would be filed the same way in the app, where it is filed once, so a second
    // call would only add Gemini's call-to-call variation.
    result.sameText = text === input.draft;
    const afterFiling = result.sameText ? beforeFiling : await fileText(text);
    result.after = { text, ...afterFiling, totalMs: total(input.scribeMs, correction.ms, afterFiling.filing?.ms) };
  }

  if (input.key !== undefined) {
    before.score = characterErrorRate(input.draft, input.key);
    if (result.after.text !== undefined) {
      result.after.score = characterErrorRate(result.after.text, input.key);
      const set = findFixes(input.draft, input.key);
      const check = checkText(set, result.after.text);
      result.fixCheck = { fixes: set.fixes.length, made: check.fixed.filter(Boolean).length, newErrors: check.newErrors.length };
    }
  }
  return result;
}

// Never prints the transcripts: scores, counts, times, and the short English topic and tags.
function printClip(r: TwoStepResult): void {
  const { before, after, correction } = r;
  const errors = !r.hasKey ? "no answer key" : before.score && after.score ? `errors ${pct(before.score.rate)} → ${pct(after.score.rate)}` : "errors ?";
  const edits = correction.error ? `correction FAILED: ${printable(correction.error)}` : `${correction.accepted?.length ?? 0} of ${correction.proposed?.length ?? 0} edits applied`;
  console.log(`  ${r.clip.padEnd(7)} ${errors} · ${edits} · ${secs(before.totalMs)} → ${secs(after.totalMs)}`);
  const indent = " ".repeat(10);
  for (const [name, side] of [["before", before], ["after", after]] as const) {
    if (side.filingError) console.log(`${indent}filing ${name} FAILED: ${printable(side.filingError)}`);
  }
  if (!before.filing || !after.filing) return;
  const topic = (side: Side): string => printable(side.filing?.entry.topic || "(none)");
  const tags = (side: Side): string => side.filing?.tags.join(", ") ?? "";
  const changed = changedFields(before.filing, after.filing).filter((field) => field !== "topic" && field !== "tags");
  const others = changed.length > 0 ? `changed: ${changed.join(", ")}` : "mood, amounts, reminder same";
  const arrow = (a: string, b: string): string => (a === b ? a : `${a} → ${b}`);
  console.log(`${indent}topic ${arrow(topic(before), topic(after))} · tags ${arrow(tags(before), tags(after))} · ${others}`);
}

await mkdir(OUT_DIR, { recursive: true });
const stamp = now.toISOString().replace(/[:.]/g, "-");
// Full results include all texts, so they go to spike/out/, which git ignores.
const outFile = join(OUT_DIR, `two-step-${stamp}.jsonl`);
const sheetFile = join(OUT_DIR, `two-step-${stamp}.csv`);
const thinking = { correction: options.correctThinking ?? "default", filing: options.fileThinking ?? "default" };
const models = `ElevenLabs ${SCRIBE_MODEL} + ${options.model} (thinking: correction ${thinking.correction}, filing ${thinking.filing})`;
const header = { type: "run", models: { elevenlabs: SCRIBE_MODEL, gemini: options.model }, thinking, setup: "C", now: now.toISOString(), timezone: options.timezone, wordList };
await appendFile(outFile, `${JSON.stringify(header)}\n`);

console.log(`${inputs.length} clip(s) · ${models} · correction setup C · timezone ${options.timezone}`);
if (skipped.length > 0) console.log(`Skipped, no ElevenLabs draft in spike/out: ${skipped.join(", ")}`);
console.log(`Word list: ${wordList.length} terms from ${options.words}`);
console.log(`ElevenLabs drafts come from the latest npm run transcribe; Gemini corrects and files now (${options.concurrency} clips at a time).\n`);

const results: TwoStepResult[] = new Array<TwoStepResult>(inputs.length);
await pool(
  inputs.map((input, index) => async () => {
    const result = await runClip(input);
    results[index] = result;
    printClip(result);
    await appendFile(outFile, `${JSON.stringify({ type: "clip", ...result })}\n`);
  }),
  options.concurrency,
);

await writeFile(sheetFile, toCsv([TWO_STEP_HEADER, ...results.map((r) => twoStepRow(r, models))]));

const keyed = results.filter((r) => r.before.score && r.after.score);
if (keyed.length > 0) {
  const rate = (side: "before" | "after"): number =>
    sum(keyed.map((r) => r[side].score?.errors ?? 0)) / Math.max(1, sum(keyed.map((r) => r[side].score?.referenceLength ?? 0)));
  const made = sum(keyed.map((r) => r.fixCheck?.made ?? 0));
  const fixes = sum(keyed.map((r) => r.fixCheck?.fixes ?? 0));
  const newErrors = sum(keyed.map((r) => r.fixCheck?.newErrors ?? 0));
  console.log(`\nClips with an answer key (${keyed.map((r) => r.clip).join(", ")}), pooled:`);
  console.log(`  errors ${pct(rate("before"))} before → ${pct(rate("after"))} after the corrections; made ${made} of your ${fixes} fixes, ${newErrors} new errors`);
}

const corrected = results.filter((r) => !r.correction.error);
const proposed = sum(corrected.map((r) => r.correction.proposed?.length ?? 0));
const applied = sum(corrected.map((r) => r.correction.accepted?.length ?? 0));
console.log(`\nGemini edits: ${applied} of ${proposed} applied over ${corrected.length} clip(s).`);

const compared = results.filter((r) => r.before.filing && r.after.filing && !r.sameText);
const changes = new Map<FiledField, string[]>(FILED_FIELDS.map((field) => [field, []]));
for (const r of compared) {
  if (r.before.filing && r.after.filing) for (const field of changedFields(r.before.filing, r.after.filing)) changes.get(field)?.push(r.clip);
}
console.log(`Filed differently after the corrections (of ${compared.length} clip(s) with changed text):`);
for (const [field, clips] of changes) console.log(`  ${field.padEnd(9)} ${clips.length === 0 ? "none" : clips.join(", ")}`);
const unchanged = results.filter((r) => r.sameText).map((r) => r.clip);
if (unchanged.length > 0) console.log(`No correction applied, filed once: ${unchanged.join(", ")}`);

const typical = (side: "before" | "after"): number | undefined => median(results.flatMap((r) => (r[side].totalMs === undefined ? [] : [r[side].totalMs])));
console.log(`\nMedian seconds, audio to filed entry: ${secs(typical("before"))} before (ElevenLabs + filing) · ${secs(typical("after"))} after (+ correction)`);

const failures = results.filter((r) => r.correction.error || r.before.filingError || r.after.filingError).length;
if (failures > 0) console.log(`${failures} clip(s) had a failed step; the sheet says which.`);
console.log(`\nSheet (contains your texts): ${sheetFile}`);
console.log(`Full results: ${outFile}`);
process.exitCode = failures > 0 ? 1 : 0;
