import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SUPPORTED_EXTENSIONS, mimeTypeFor } from "./audio.ts";
import { answerKeyPathFor, findClips } from "./clips.ts";
import { renderComparePage } from "./compare-page.ts";
import { SETUPS, SETUP_CONFIG, decoysIn, type ClipBase, type Comparison, type RunResult, type ScribeDraft, type Setup } from "./compare-setups.ts";
import { draftStats, keytermDraftOf, setupStats, type Stats } from "./compare-stats.ts";
import { requestCorrections } from "./correction.ts";
import { applyEdits, type DropReason } from "./edits.ts";
import { transcribeWithScribeRetry } from "./elevenlabs.ts";
import { checkText, findFixes } from "./fixes.ts";
import { pool } from "./pool.ts";
import { loadScribeCache } from "./scribe-cache.ts";
import { printable } from "./terminal.ts";
import { cleanTerms, parseTermList } from "./vocabulary.ts";

const SPIKE_DIR = resolve(import.meta.dirname, "..");
const OUT_DIR = join(SPIKE_DIR, "out");
const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_WORD_LIST = join(SPIKE_DIR, "clips", "vocabulary.txt");

// Words never said in any clip, mixed into the word list. A setup that writes one made it up.
const DECOYS = ["Arteta", "Salah", "Chelsea", "Python", "deadline", "invoice"];

const HELP = `Usage: npm run compare -- [options] [clip or folder ...]

Runs the correction pipeline before and after the fixes on every clip with an answer key:
${SETUPS.map((s) => `  ${s}  ${SETUP_CONFIG[s].about}`).join("\n")}
Gemini listens to the audio in every setup. Prints totals, never the text; the runs and a
comparison page go to spike/out/, which git ignores. Default folder: spike/clips.

  --setups <list>    setups to run (default ${SETUPS.join(",")})
  --runs <n>         runs per setup and clip (default 3)
  --model <id>       Gemini model (default ${DEFAULT_MODEL})
  --words <file>     word list for C and D, one term per line (default spike/clips/vocabulary.txt)
  --concurrency <n>  Gemini calls at a time (default 4)
  --timeout <s>      seconds to wait for one Gemini call (default 240; slowness is a result too)
`;

interface Options {
  setups: Setup[];
  runs: number;
  model: string;
  words: string;
  concurrency: number;
  timeoutMs: number;
  targets: string[];
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const isSetup = (value: string): value is Setup => (SETUPS as readonly string[]).includes(value);

function readOptions(): Options {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        setups: { type: "string", default: SETUPS.join(",") },
        runs: { type: "string", default: "3" },
        model: { type: "string", default: DEFAULT_MODEL },
        words: { type: "string", default: DEFAULT_WORD_LIST },
        concurrency: { type: "string", default: "4" },
        timeout: { type: "string", default: "240" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(HELP);
      process.exit(0);
    }
    const setups = values.setups.split(",").map((s) => s.trim().toUpperCase());
    const unknown = setups.filter((s) => !isSetup(s));
    if (unknown.length > 0) fail(`unknown setup: ${unknown.join(", ")}\n\n${HELP}`);
    const runs = Number(values.runs);
    const concurrency = Number(values.concurrency);
    if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail("--runs must be a whole number from 1 to 10");
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) fail("--concurrency must be a whole number from 1 to 8");
    const timeout = Number(values.timeout);
    if (!Number.isFinite(timeout) || timeout < 10 || timeout > 600) fail("--timeout must be from 10 to 600 seconds");
    return {
      setups: SETUPS.filter((s) => setups.includes(s)),
      runs,
      model: values.model,
      words: values.words,
      concurrency,
      timeoutMs: Math.round(timeout * 1000),
      targets: positionals.length > 0 ? positionals : [join(SPIKE_DIR, "clips")],
    };
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
const pct = (x: number | undefined): string => (x === undefined ? "–" : `${(x * 100).toFixed(1)}%`);
const one = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));

function countReasons(reasons: readonly DropReason[]): Partial<Record<DropReason, number>> {
  const counts: Partial<Record<DropReason, number>> = {};
  for (const reason of reasons) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}

const options = readOptions();
const geminiKey = process.env.GEMINI_API_KEY?.trim();
if (!geminiKey) fail("GEMINI_API_KEY is not set. Put GEMINI_API_KEY=<key> in .env at the project root.");
const elevenlabsKey = process.env.ELEVENLABS_API_KEY?.trim();
if (options.setups.includes("D") && !elevenlabsKey) fail("Setup D calls ElevenLabs: ELEVENLABS_API_KEY is not set.");
const usesWordList = options.setups.some((s) => SETUP_CONFIG[s].wordListToGemini || SETUP_CONFIG[s].wordListToScribe);

const cache = await loadScribeCache(OUT_DIR);
const clipPaths = await findClips(options.targets);
if (clipPaths.length === 0) fail(`No audio clips found in ${options.targets.join(", ")}.\nSupported formats: ${SUPPORTED_EXTENSIONS.join(" ")}`);

interface ClipInput {
  path: string;
  audio: Buffer;
  mimeType: string;
  base: ClipBase;
}

const inputs: ClipInput[] = [];
const skipped: string[] = [];
for (const path of clipPaths) {
  const clip = basename(path);
  const key = await readFile(answerKeyPathFor(path), "utf8").catch(() => undefined);
  const cached = cache.get(clip);
  if (key === undefined || cached === undefined) {
    skipped.push(`${clip} (${key === undefined ? "no answer key" : "no ElevenLabs draft in spike/out"})`);
    continue;
  }
  const set = findFixes(cached.text, key);
  const draft: ScribeDraft = { text: cached.text, check: checkText(set, cached.text), decoys: [], ...(cached.ms !== undefined && { ms: cached.ms }) };
  inputs.push({ path, audio: await readFile(path), mimeType: mimeTypeFor(path) ?? "application/octet-stream", base: { clip, key, set, draft } });
}
if (inputs.length === 0) fail("No clip has both an answer key (<clip>.txt) and a draft from npm run transcribe.");

// Decoys must be words no one said: one that is in a key or draft would be a real word there.
const everything = inputs.map((i) => `${i.base.key}\n${i.base.draft.text}`).join("\n");
const decoys = usesWordList ? DECOYS.filter((d) => decoysIn(everything, [d]).length === 0) : [];
const ownTerms = usesWordList ? parseTermList(await readFile(options.words, "utf8").catch(() => fail(`No word list at ${options.words}.`))) : [];
const wordList = cleanTerms([...ownTerms, ...decoys]).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
for (const input of inputs) input.base.draft.decoys = decoysIn(input.base.draft.text, decoys);

await mkdir(OUT_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
// Full results include all texts, so they go to spike/out/, which git ignores.
const outFile = join(OUT_DIR, `compare-${stamp}.jsonl`);
const record = (line: Record<string, unknown>): Promise<void> => appendFile(outFile, `${JSON.stringify(line)}\n`);
await record({ type: "comparison", model: options.model, runs: options.runs, setups: options.setups, wordList, decoys });

console.log(`${inputs.length} clip(s) · setups ${options.setups.join(", ")} · ${options.runs} run(s) each · Gemini ${options.model}`);
if (skipped.length > 0) console.log(`Skipped: ${skipped.join(", ")}`);
if (usesWordList) console.log(`Word list: ${ownTerms.length} terms from ${options.words}, plus ${decoys.length} decoys`);

if (options.setups.includes("D") && elevenlabsKey) {
  console.log("\nElevenLabs with the word list as keyterms:");
  await pool(
    inputs.map((input) => async () => {
      const started = performance.now();
      try {
        const scribe = await transcribeWithScribeRetry(elevenlabsKey, {
          audio: input.audio,
          mimeType: input.mimeType,
          extension: extname(input.path).toLowerCase(),
          keyterms: wordList,
        });
        const ms = Math.round(performance.now() - started);
        const check = checkText(input.base.set, scribe.text);
        input.base.keytermDraft = { text: scribe.text, check, decoys: decoysIn(scribe.text, decoys), ms };
        console.log(`  ${input.base.clip.padEnd(8)} ${pct(check.errors / Math.max(1, input.base.set.key.chars.length))} errors (draft was ${pct(input.base.draft.check.errors / Math.max(1, input.base.set.key.chars.length))}) · ${(ms / 1000).toFixed(1)} s`);
      } catch (error) {
        input.base.keytermDraft = { error: errorMessage(error) };
        console.log(`  ${input.base.clip.padEnd(8)} FAILED: ${printable(errorMessage(error))}`);
      }
      await record({ type: "keyterm-draft", clip: input.base.clip, ...input.base.keytermDraft });
    }),
    2,
  );
}

const results: RunResult[] = [];
const tasks: Array<() => Promise<void>> = [];
for (let run = 1; run <= options.runs; run++) {
  for (const input of inputs) {
    for (const setup of options.setups) {
      tasks.push(async () => {
        const config = SETUP_CONFIG[setup];
        const { base } = input;
        const result: RunResult = { setup, clip: base.clip, run, ms: 0 };
        const source = config.wordListToScribe ? keytermDraftOf(base)?.text : base.draft.text;
        if (source === undefined) {
          result.error = "no ElevenLabs draft with keyterms";
        } else {
          // The first pipeline sent and matched the raw draft; the fixes work on its NFC form.
          const draft = config.policy.exactQuotes ? source : source.normalize("NFC");
          const started = performance.now();
          try {
            const correction = await requestCorrections(geminiKey, {
              model: options.model,
              draft,
              audio: { data: input.audio, mimeType: input.mimeType },
              languageHint: "Burmese",
              instructions: config.instructions,
              vocabulary: config.wordListToGemini ? wordList : undefined,
              timeoutMs: options.timeoutMs,
            });
            const applied = applyEdits(draft, correction.edits, { listened: true, ...config.policy });
            const check = checkText(base.set, applied.text);
            Object.assign(result, {
              edits: correction.edits,
              accepted: applied.accepted.length,
              nearMatches: applied.nearMatches,
              dropped: countReasons(applied.dropped.map((d) => d.reason)),
              check,
              decoys: decoysIn(applied.text, decoys),
            });
          } catch (error) {
            result.error = errorMessage(error);
          }
          result.ms = Math.round(performance.now() - started);
        }
        results.push(result);
        await record({ type: "run", ...result, check: result.check && { ...result.check, fixed: result.check.fixed.flatMap((f, k) => (f ? [k] : [])) } });
        const made = result.check?.fixed.filter(Boolean).length;
        const status = result.check
          ? `${pct(result.check.errors / Math.max(1, base.set.key.chars.length))} errors, ${made} of ${base.set.fixes.length} fixes, ${result.check.newErrors.length} wrong`
          : `FAILED: ${printable(result.error ?? "")}`;
        console.log(`  ${setup} ${base.clip.padEnd(8)} run ${run}: ${status} · ${(result.ms / 1000).toFixed(0)} s`);
      });
    }
  }
}
console.log(`\nGemini corrections (${tasks.length} calls, ${options.concurrency} at a time):`);
await pool(tasks, options.concurrency);

const comparison: Comparison = {
  model: options.model,
  runs: options.runs,
  setups: options.setups,
  wordList,
  decoys,
  clips: inputs.map((i) => i.base),
  results,
};

const totalFixes = inputs.reduce((sum, i) => sum + i.base.set.fixes.length, 0);
const totalEnglish = inputs.reduce((sum, i) => sum + i.base.set.fixes.filter((f) => f.english).length, 0);
const line = (name: string, s: Stats): string =>
  `  ${name.padEnd(36)} ${pct(s.errorRate).padStart(6)}   ${one(s.fixesMade).padStart(5)} of ${totalFixes}   ${one(s.englishMade).padStart(4)} of ${totalEnglish}   ${one(s.newErrors).padStart(5)}   ${String(s.decoys).padStart(3)}${s.failed ? `   ${s.failed} failed` : ""}`;
console.log(`\nTotals (per run, summed over clips)       errors   your fixes   English    wrong  decoys`);
console.log(line("ElevenLabs draft, no Gemini", draftStats(comparison.clips, (b) => b.draft)));
if (options.setups.includes("D")) console.log(line("ElevenLabs + word list, no Gemini", draftStats(comparison.clips, keytermDraftOf)));
for (const setup of options.setups) console.log(line(SETUP_CONFIG[setup].name, setupStats(comparison, setup)));

const pagePath = join(OUT_DIR, `compare-${stamp}.html`);
await writeFile(pagePath, renderComparePage(comparison));
console.log(`\nComparison page (contains your texts): ${pagePath}`);
console.log(`Runs: ${outFile}`);
