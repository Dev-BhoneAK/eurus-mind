import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SUPPORTED_EXTENSIONS, mimeTypeFor } from "./audio.ts";
import { characterErrorRate, type CharErrorRate } from "./cer.ts";
import { findClips } from "./clips.ts";
import { EntryDraftSchema } from "./contract.ts";
import { requestCorrections } from "./correction.ts";
import { applyEdits } from "./edits.ts";
import { SCRIBE_MODEL, transcribeWithScribeRetry } from "./elevenlabs.ts";
import { callGeminiWithRetry } from "./gemini.ts";
import { printable } from "./terminal.ts";

const SPIKE_DIR = resolve(import.meta.dirname, "..");
const DEFAULT_MODEL = "gemini-3.5-flash-lite";

const PIPELINES = ["A", "B1", "B2", "B3"] as const;
type Pipeline = (typeof PIPELINES)[number];
const PIPELINE_NAMES: Record<Pipeline, string> = {
  A: "Gemini alone (one call)",
  B1: "ElevenLabs alone",
  B2: "ElevenLabs + Gemini correction, listening",
  B3: "ElevenLabs + Gemini correction, text only",
};

const HELP = `Usage: npm run evaluate -- [options] [clip or folder ...]

Scores every clip that has an answer key (<clip>.txt next to the audio) with four pipelines:
${PIPELINES.map((p) => `  ${p.padEnd(3)} ${PIPELINE_NAMES[p]}`).join("\n")}
Prints character error rates, edit counts and times, never the text. Default folder: spike/clips.

  --model <id>   Gemini model for A, B2 and B3 (default ${DEFAULT_MODEL})
  --lang <name>  language named in the prompts (default Burmese)
  --tz <zone>    timezone for pipeline A (default: this computer's)
  --fresh        transcribe again with ElevenLabs instead of reusing the latest npm run transcribe results
`;

interface PipelineRun {
  text?: string;
  /** Total time to produce this text; for B2 and B3 it includes the ElevenLabs step. */
  ms?: number;
  score?: CharErrorRate;
  error?: string;
  edits?: { proposed: number; accepted: number; dropped: Record<string, number> };
}

interface ClipEvaluation {
  clip: string;
  model: string;
  referenceLength: number;
  runs: Partial<Record<Pipeline, PipelineRun>>;
}

interface Options {
  model: string;
  languageHint: string;
  timezone: string;
  fresh: boolean;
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
        lang: { type: "string", default: "Burmese" },
        tz: { type: "string" },
        fresh: { type: "boolean", default: false },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(HELP);
      process.exit(0);
    }
    return {
      model: values.model,
      languageHint: values.lang,
      timezone: values.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      fresh: values.fresh,
      targets: positionals.length > 0 ? positionals : [join(SPIKE_DIR, "clips")],
    };
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
}

const referencePathFor = (clip: string): string => join(dirname(clip), `${basename(clip, extname(clip))}.txt`);
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";

// The latest `npm run transcribe` results, by clip name: the drafts the answer keys were made from.
async function loadScribeCache(): Promise<Map<string, { text: string; ms: number | undefined }>> {
  const outDir = join(SPIKE_DIR, "out");
  const latest = (await readdir(outDir).catch(() => [] as string[])).filter((n) => n.startsWith("scribe-")).sort().at(-1);
  const cache = new Map<string, { text: string; ms: number | undefined }>();
  if (!latest) return cache;
  for (const line of (await readFile(join(outDir, latest), "utf8")).split("\n")) {
    if (!line.trim()) continue;
    const record: unknown = JSON.parse(line);
    if (record && typeof record === "object" && "clip" in record && "text" in record) {
      const { clip, text } = record as { clip: unknown; text: unknown };
      const ms = "ms" in record && typeof record.ms === "number" ? record.ms : undefined;
      if (typeof clip === "string" && typeof text === "string") cache.set(clip, { text, ms });
    }
  }
  return cache;
}

async function timed(produce: () => Promise<Omit<PipelineRun, "ms">>, extraMs = 0): Promise<PipelineRun> {
  const started = performance.now();
  try {
    const run = await produce();
    return { ...run, ms: extraMs + Math.round(performance.now() - started) };
  } catch (error) {
    return { error: errorMessage(error), ms: extraMs + Math.round(performance.now() - started) };
  }
}

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

async function evaluateClip(
  clip: string,
  reference: string,
  options: Options,
  keys: { gemini: string; elevenlabs: string | undefined },
  cached: { text: string; ms: number | undefined } | undefined,
): Promise<ClipEvaluation> {
  const audio = await readFile(clip);
  const mimeType = mimeTypeFor(clip) ?? "application/octet-stream";
  const runs: ClipEvaluation["runs"] = {};

  runs.A = await timed(async () => {
    const response = await callGeminiWithRetry(keys.gemini, {
      model: options.model,
      audio,
      mimeType,
      context: { now: new Date(), timezone: options.timezone, languageHint: options.languageHint },
    });
    return { text: EntryDraftSchema.parse(JSON.parse(response.text)).cleaned_text };
  });

  if (cached && !options.fresh) runs.B1 = { text: cached.text, ...(cached.ms !== undefined && { ms: cached.ms }) };
  else if (!keys.elevenlabs) runs.B1 = { error: "no cached draft and ELEVENLABS_API_KEY is not set" };
  else {
    const elevenlabsKey = keys.elevenlabs;
    runs.B1 = await timed(async () => {
      const scribe = await transcribeWithScribeRetry(elevenlabsKey, { audio, mimeType, extension: extname(clip).toLowerCase() });
      return { text: scribe.text };
    });
  }

  const draft = runs.B1.text;
  for (const [pipeline, listened] of [["B2", true], ["B3", false]] as const) {
    if (draft === undefined) {
      runs[pipeline] = { error: "no ElevenLabs draft to correct" };
      continue;
    }
    runs[pipeline] = await timed(async () => {
      const correction = await requestCorrections(keys.gemini, {
        model: options.model,
        draft,
        audio: listened ? { data: audio, mimeType } : undefined,
        languageHint: options.languageHint,
      });
      const applied = applyEdits(draft, correction.edits, { listened });
      return {
        text: applied.text,
        edits: {
          proposed: correction.edits.length,
          accepted: applied.accepted.length,
          dropped: countBy(applied.dropped.map((d) => d.reason)),
        },
      };
    }, runs.B1.ms ?? 0);
  }

  for (const pipeline of PIPELINES) {
    const run = runs[pipeline];
    if (run?.text !== undefined) run.score = characterErrorRate(run.text, reference);
  }
  return { clip: basename(clip), model: options.model, referenceLength: characterErrorRate(reference, reference).referenceLength, runs };
}

const percent = (rate: number): string => `${(rate * 100).toFixed(1)}%`;
const seconds = (ms: number | undefined): string => (ms === undefined ? "?" : `${(ms / 1000).toFixed(1)} s`);

// Never prints the text: scores, edit counts and times only.
function printClip(e: ClipEvaluation): void {
  const cells = PIPELINES.map((p) => {
    const run = e.runs[p];
    return (run?.score ? percent(run.score.rate) : "error").padEnd(8);
  });
  const b2 = e.runs.B2?.edits;
  const editsCell = b2 ? `${b2.accepted}/${b2.proposed}` : "-";
  console.log(`${e.clip.padEnd(9)}${String(e.referenceLength).padStart(6)}   ${cells.join("")}${editsCell.padEnd(10)}${seconds(e.runs.B2?.ms)}`);
  for (const p of PIPELINES) {
    const error = e.runs[p]?.error;
    if (error) console.log(`         ${p} failed: ${printable(error)}`);
  }
}

function printSummary(evaluations: readonly ClipEvaluation[]): void {
  console.log(`\nOverall, pooled over all clips (longer clips weigh more):`);
  const totals = PIPELINES.map((p) => {
    const scored = evaluations.flatMap((e) => (e.runs[p]?.score ? [e.runs[p].score] : []));
    const errors = scored.reduce((sum, s) => sum + s.errors, 0);
    const length = scored.reduce((sum, s) => sum + s.referenceLength, 0);
    const times = evaluations.flatMap((e) => (e.runs[p]?.ms === undefined || e.runs[p]?.error ? [] : [e.runs[p].ms])).sort((a, b) => a - b);
    return { p, rate: length > 0 ? errors / length : undefined, clips: scored.length, medianMs: times[Math.floor(times.length / 2)] };
  });
  for (const t of totals) {
    const rate = t.rate === undefined ? "no scores" : `${percent(t.rate)} errors · ${percent(1 - t.rate)} right`;
    console.log(`  ${t.p.padEnd(3)} ${PIPELINE_NAMES[t.p].padEnd(44)} ${rate.padEnd(28)} ${t.clips} clip(s) · median ${seconds(t.medianMs)}`);
  }
  const best = totals.filter((t) => t.rate !== undefined).sort((a, b) => (a.rate ?? 1) - (b.rate ?? 1))[0];
  if (best) console.log(`\nFewest errors: ${best.p} (${PIPELINE_NAMES[best.p]}).`);

  for (const p of ["B2", "B3"] as const) {
    const edits = evaluations.flatMap((e) => (e.runs[p]?.edits ? [e.runs[p].edits] : []));
    if (edits.length === 0) continue;
    const proposed = edits.reduce((sum, x) => sum + x.proposed, 0);
    const accepted = edits.reduce((sum, x) => sum + x.accepted, 0);
    const reasons = countBy(edits.flatMap((x) => Object.entries(x.dropped).flatMap(([reason, n]) => Array<string>(n).fill(reason))));
    const why = Object.entries(reasons).map(([reason, n]) => `${n} ${reason}`).join(", ");
    console.log(`${p} edits: ${accepted} of ${proposed} applied${why ? `; dropped: ${why}` : ""}.`);
  }
}

const options = readOptions();
const geminiKey = process.env.GEMINI_API_KEY?.trim();
if (!geminiKey) fail("GEMINI_API_KEY is not set. Put GEMINI_API_KEY=<key> in .env at the project root.");
const elevenlabsKey = process.env.ELEVENLABS_API_KEY?.trim() || undefined;

const clips = await findClips(options.targets);
if (clips.length === 0) fail(`No audio clips found in ${options.targets.join(", ")}.\nSupported formats: ${SUPPORTED_EXTENSIONS.join(" ")}`);
const withKey: Array<{ clip: string; reference: string }> = [];
const missing: string[] = [];
for (const clip of clips) {
  const reference = await readFile(referencePathFor(clip), "utf8").catch(() => undefined);
  if (reference === undefined) missing.push(basename(clip));
  else withKey.push({ clip, reference });
}
if (withKey.length === 0) {
  fail("No answer keys yet. When a draft is corrected, rename it from N.draft.txt to N.txt next to the audio.");
}

const cache = await loadScribeCache();
const outDir = join(SPIKE_DIR, "out");
await mkdir(outDir, { recursive: true });
// Full results include all transcripts, so they go to spike/out/, which git ignores.
const outFile = join(outDir, `evaluate-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);

console.log(`${withKey.length} clip(s) with an answer key · Gemini ${options.model} · ElevenLabs ${SCRIBE_MODEL} · language ${options.languageHint}`);
if (missing.length > 0) console.log(`No answer key yet: ${missing.join(", ")}`);
console.log(`\nclip      chars   ${PIPELINES.map((p) => p.padEnd(8)).join("")}B2 edits  B2 time`);

const evaluations: ClipEvaluation[] = [];
for (const { clip, reference } of withKey) {
  const evaluation = await evaluateClip(clip, reference, options, { gemini: geminiKey, elevenlabs: elevenlabsKey }, cache.get(basename(clip)));
  printClip(evaluation);
  evaluations.push(evaluation);
  await appendFile(outFile, `${JSON.stringify(evaluation)}\n`);
}
printSummary(evaluations);
console.log(`\nError rate = characters wrong ÷ characters in your answer key (spaces, punctuation and digit style ignored).`);
console.log(`Results, including all texts, saved to ${outFile}`);
