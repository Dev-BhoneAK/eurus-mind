import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { MAX_AUDIO_BYTES, SUPPORTED_EXTENSIONS, mimeTypeFor } from "./audio.ts";
import { findClips } from "./clips.ts";
import { SCRIBE_MODEL, transcribeWithScribeRetry } from "./elevenlabs.ts";
import { describeMix, scriptMix, type ScriptMix } from "./scripts.ts";
import { printable } from "./terminal.ts";

const SPIKE_DIR = resolve(import.meta.dirname, "..");

const HELP = `Usage: npm run transcribe -- [options] [clip or folder ...]

Transcribes each clip with ElevenLabs Scribe (${SCRIBE_MODEL}), clean verbatim: no fillers,
false starts or non-speech sounds. Prints language, length and timing, never the text.
Default folder: spike/clips. Full results go to spike/out/, which git ignores.

  --lang <code>   language code, e.g. mya (Burmese) or eng (default: detected by Scribe)
  --drafts        also write <clip>.draft.txt next to each clip, as a starting point for your
                  reference transcript; an existing draft is never overwritten
`;

interface TranscribeResult {
  clip: string;
  provider: "elevenlabs";
  model: string;
  ms?: number;
  attempts?: number;
  language?: string;
  language_probability?: number;
  audio_seconds?: number;
  mix?: ScriptMix;
  text?: string;
  error?: string;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readOptions(): { languageCode: string | undefined; drafts: boolean; targets: string[] } {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        lang: { type: "string" },
        drafts: { type: "boolean", default: false },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(HELP);
      process.exit(0);
    }
    return {
      languageCode: values.lang,
      drafts: values.drafts,
      targets: positionals.length > 0 ? positionals : [join(SPIKE_DIR, "clips")],
    };
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
}

const exists = (path: string): Promise<boolean> => access(path).then(
  () => true,
  () => false,
);

async function transcribeClip(path: string, apiKey: string, languageCode: string | undefined): Promise<TranscribeResult> {
  const audio = await readFile(path);
  const result: TranscribeResult = { clip: basename(path), provider: "elevenlabs", model: SCRIBE_MODEL };
  if (audio.length > MAX_AUDIO_BYTES) return { ...result, error: "file is too big for a test clip" };

  const started = performance.now();
  try {
    const scribe = await transcribeWithScribeRetry(apiKey, {
      audio,
      mimeType: mimeTypeFor(path) ?? "application/octet-stream",
      extension: extname(path).toLowerCase(),
      languageCode,
    });
    return {
      ...result,
      ms: Math.round(performance.now() - started),
      attempts: scribe.attempts,
      ...(scribe.languageCode !== undefined && { language: scribe.languageCode }),
      ...(scribe.languageProbability !== undefined && { language_probability: scribe.languageProbability }),
      ...(scribe.audioSeconds !== undefined && { audio_seconds: scribe.audioSeconds }),
      mix: scriptMix(scribe.text),
      text: scribe.text,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...result, ms: Math.round(performance.now() - started), error: message };
  }
}

// Never prints the transcript: only facts about it.
function printResult(r: TranscribeResult, draftNote: string): void {
  const name = r.clip.padEnd(8);
  if (r.error) {
    console.log(`${name} FAILED: ${printable(r.error.split("\n")[0] ?? "")}`);
    return;
  }
  const language = printable(r.language ?? "?");
  const probability = r.language_probability === undefined ? "" : ` ${Math.round(r.language_probability * 100)}%`;
  const facts = [
    `${language}${probability}`,
    r.audio_seconds === undefined ? undefined : `${r.audio_seconds.toFixed(0)} s audio`,
    r.mix ? describeMix(r.mix) : undefined,
    r.mix ? `${r.mix.chars} chars` : undefined,
    r.ms === undefined ? undefined : `${(r.ms / 1000).toFixed(1)} s`,
    r.attempts !== undefined && r.attempts > 1 ? `${r.attempts} attempts` : undefined,
  ].filter((fact) => fact !== undefined);
  console.log(`${name} ${facts.join(" · ")}${draftNote}`);
}

const { languageCode, drafts, targets } = readOptions();
const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
if (!apiKey) fail("ELEVENLABS_API_KEY is not set. Add the line ELEVENLABS_API_KEY=<your key> to .env in the project root.");

const clips = await findClips(targets);
if (clips.length === 0) fail(`No audio clips found in ${targets.join(", ")}.\nSupported formats: ${SUPPORTED_EXTENSIONS.join(" ")}`);

// Results hold transcripts of real speech, so they go to spike/out/, which git ignores.
const outDir = join(SPIKE_DIR, "out");
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, `scribe-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
console.log(`${clips.length} clip(s) · ElevenLabs ${SCRIBE_MODEL} · language ${languageCode ?? "auto-detected"}`);

const results: TranscribeResult[] = [];
let written = 0;
let kept = 0;
for (const clip of clips) {
  const result = await transcribeClip(clip, apiKey, languageCode);
  let draftNote = "";
  if (drafts && result.text !== undefined) {
    // Drafts sit next to the audio (git ignores spike/clips/). An existing one may hold the
    // user's edits, so it is never overwritten.
    const draftPath = join(dirname(clip), `${basename(clip, extname(clip))}.draft.txt`);
    if (await exists(draftPath)) {
      kept++;
      draftNote = " · existing draft kept";
    } else {
      await writeFile(draftPath, `${result.text.trim()}\n`);
      written++;
      draftNote = " · draft written";
    }
  }
  printResult(result, draftNote);
  results.push(result);
  await appendFile(outFile, `${JSON.stringify(result)}\n`);
}

const done = results.filter((r) => r.error === undefined);
const times = done.flatMap((r) => (r.ms === undefined ? [] : [r.ms])).sort((a, b) => a - b);
console.log(`\n${done.length} of ${results.length} clip(s) transcribed.`);
if (times.length > 0) console.log(`Median time: ${((times[Math.floor(times.length / 2)] ?? 0) / 1000).toFixed(1)} s.`);
if (drafts) console.log(`Drafts: ${written} written, ${kept} existing kept, next to the clips in ${dirname(clips[0] ?? "")}.`);
console.log(`Results saved to ${outFile}`);
process.exitCode = done.length === results.length ? 0 : 1;
