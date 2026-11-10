import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { mimeTypeFor } from "./audio.ts";

// Natural order, so 2.m4a comes before 10.m4a.
export function byClipName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

// Expands folders (one level) and keeps only supported audio files.
export async function findClips(targets: readonly string[]): Promise<string[]> {
  const clips: string[] = [];
  for (const target of targets) {
    const info = await stat(target).catch(() => undefined);
    if (!info) console.warn(`not found: ${target}`);
    else if (info.isDirectory()) {
      for (const name of (await readdir(target)).sort(byClipName)) {
        if (!name.startsWith(".") && mimeTypeFor(name)) clips.push(join(target, name));
      }
    } else if (mimeTypeFor(target)) clips.push(target);
    else console.warn(`skipping ${target}: not a supported audio format`);
  }
  return clips;
}
