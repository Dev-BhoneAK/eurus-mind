import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export interface CachedDraft {
  text: string;
  ms: number | undefined;
}

const CachedLineSchema = z.object({ clip: z.string(), text: z.string(), ms: z.number().optional() });

// The latest `npm run transcribe` results, by clip name: the drafts the answer keys were made from.
export async function loadScribeCache(outDir: string): Promise<Map<string, CachedDraft>> {
  const latest = (await readdir(outDir).catch(() => [] as string[]))
    .filter((name) => name.startsWith("scribe-"))
    .sort()
    .at(-1);
  const cache = new Map<string, CachedDraft>();
  if (!latest) return cache;
  for (const line of (await readFile(join(outDir, latest), "utf8")).split("\n")) {
    if (!line.trim()) continue;
    // A failed transcription has no text; it simply isn't cached.
    const parsed = CachedLineSchema.safeParse(JSON.parse(line));
    if (parsed.success) cache.set(parsed.data.clip, { text: parsed.data.text, ms: parsed.data.ms });
  }
  return cache;
}
