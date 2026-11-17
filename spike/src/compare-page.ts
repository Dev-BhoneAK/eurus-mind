import { clustersOf, snapToSyllables, widenToSpaces, withContext } from "./clusters.ts";
import { SETUP_CONFIG, type ClipBase, type Comparison, type Setup } from "./compare-setups.ts";
import { draftStats, errorRange, keytermDraftOf, setupStats, type Stats } from "./compare-stats.ts";
import { align, rawRange, scoredRange, type ErrorSpot, type Fix, type TextCheck } from "./fixes.ts";

// The comparison as one HTML page: totals, each clip, each of your English-word fixes, every fix,
// and the wrong changes each setup made. It holds diary text, so compare.ts writes it to
// spike/out/, which git ignores.

const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));

const BLANK = /^[\s\p{P}\p{S}​-‍⁠﻿]*$/u;

/** Both texts as HTML, with the clusters that differ between them marked. */
export function markDiff(a: string, b: string, cls: string): [string, string] {
  const ca = clustersOf(a);
  const cb = clustersOf(b);
  const wrap = (c: string): string => (BLANK.test(c) ? esc(c) : `<mark class="${cls}">${esc(c)}</mark>`);
  let i = 0;
  let j = 0;
  let outA = "";
  let outB = "";
  for (const op of align(ca, cb)) {
    if (op === "=") {
      outA += esc(ca[i++] ?? "");
      outB += esc(cb[j++] ?? "");
    } else if (op === "s") {
      outA += wrap(ca[i++] ?? "");
      outB += wrap(cb[j++] ?? "");
    } else if (op === "d") outA += wrap(ca[i++] ?? "");
    else outB += wrap(cb[j++] ?? "");
  }
  const joined = (html: string): string => html.replaceAll(`</mark><mark class="${cls}">`, "");
  return [joined(outA), joined(outB)];
}

// One of your fixes with a few words around it, in the draft and in your key.
function fixPair(base: ClipBase, fix: Fix): [string, string] {
  const { draft, key, keyAt } = base.set;
  const [wa, wb] = widenToSpaces(draft.nfc, ...rawRange(draft, fix.d0, fix.d1));
  const [w0, w1] = scoredRange(draft, wa, wb);
  const k0 = Math.min(keyAt[w0] ?? fix.k0, fix.k0);
  const k1 = Math.max(keyAt[w1] ?? fix.k1, fix.k1);
  const [ka, kb] = snapToSyllables(key.nfc, ...rawRange(key, k0, k1));
  return markDiff(draft.nfc.slice(wa, wb), key.nfc.slice(ka, kb), "off");
}

// A wrong change with a little context: what the setup wrote, and your key.
function spotPair(key: string, spot: ErrorSpot, text: string): [string, string] {
  const [ka, kb] = withContext(key, spot.key[0], spot.key[1], 4);
  const [ta, tb] = withContext(text, spot.text[0], spot.text[1], 4);
  return markDiff(text.slice(ta, tb), key.slice(ka, kb), "off");
}

const pct = (x: number | undefined): string => (x === undefined ? "–" : `${(x * 100).toFixed(1)}%`);
const one = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const secs = (ms: number | undefined): string => (ms === undefined ? "–" : `${(ms / 1000).toFixed(0)} s`);
const clipName = (clip: string): string => clip.replace(/\.[^.]+$/, "");

function checksOf(c: Comparison, setup: Setup, base: ClipBase): TextCheck[] {
  return c.results.flatMap((r) => (r.setup === setup && r.clip === base.clip && r.check ? [r.check] : []));
}

function madeCell(made: number, runs: number): string {
  if (runs === 0) return `<td class="cell">–</td>`;
  const cls = made === runs ? "all" : made === 0 ? "nil" : "some";
  return `<td class="cell ${cls}">${made}/${runs}</td>`;
}

function summaryRow(name: string, about: string, s: Stats, totalFixes: number, totalEnglish: number, bold: boolean): string {
  const failed = s.failed ? ` <span class="warn">${s.failed} failed</span>` : "";
  return `<tr${bold ? ' class="setup"' : ""}><td><b>${esc(name)}</b><span class="about">${esc(about)}</span></td><td class="num"><b>${pct(s.errorRate)}</b></td><td class="num">${one(s.fixesMade)} <span class="of">of ${totalFixes}</span></td><td class="num">${one(s.englishMade)} <span class="of">of ${totalEnglish}</span></td><td class="num">${one(s.newErrors)}</td><td class="num">${s.decoys}</td><td class="num">${secs(s.medianMs)}${failed}</td></tr>`;
}

function fixMatrix(c: Comparison, englishOnly: boolean): string {
  const withKeyterms = c.setups.includes("D");
  const head = `<tr><th>Clip</th><th>ElevenLabs draft</th><th>Yours</th>${withKeyterms ? "<th>ElevenLabs + list</th>" : ""}${c.setups.map((s) => `<th>${s}</th>`).join("")}</tr>`;
  const sections = c.clips.map((base) => {
    const rows = base.set.fixes.flatMap((fix, k) => {
      if (englishOnly && !fix.english) return [];
      const [draft, yours] = fixPair(base, fix);
      const kd = keytermDraftOf(base);
      const keytermCell = withKeyterms ? `<td class="cell ${kd?.check.fixed[k] ? "all" : "nil"}">${kd ? (kd.check.fixed[k] ? "✓" : "·") : "–"}</td>` : "";
      const cells = c.setups.map((s) => {
        const checks = checksOf(c, s, base);
        return madeCell(checks.filter((ch) => ch.fixed[k]).length, checks.length);
      });
      return [`<tr><td class="n">${esc(clipName(base.clip))}</td><td class="my">${draft}</td><td class="my">${yours}</td>${keytermCell}${cells.join("")}</tr>`];
    });
    return { base, rows };
  });
  if (englishOnly) {
    const rows = sections.flatMap((s) => s.rows);
    return rows.length ? `<div class="scroll"><table class="matrix"><thead>${head}</thead><tbody>${rows.join("")}</tbody></table></div>` : `<p class="none">No English-word fixes.</p>`;
  }
  return sections
    .map(({ base, rows }) => `<details><summary>Clip ${esc(clipName(base.clip))}: ${base.set.fixes.length} fixes</summary><div class="scroll"><table class="matrix"><thead>${head}</thead><tbody>${rows.join("")}</tbody></table></div></details>`)
    .join("");
}

interface Spot {
  clip: string;
  theirs: string;
  yours: string;
  runs: number;
}

function wrongSpots(c: Comparison, setup: Setup | "keyterms"): Spot[] {
  const seen = new Map<string, Spot>();
  for (const base of c.clips) {
    const checks: TextCheck[] = setup === "keyterms" ? [keytermDraftOf(base)?.check].filter((x): x is TextCheck => x !== undefined) : checksOf(c, setup, base);
    for (const check of checks) {
      for (const spot of check.newErrors) {
        const [theirs, yours] = spotPair(base.set.key.nfc, spot, check.text);
        const id = `${base.clip}|${spot.key[0]}|${spot.key[1]}|${theirs}`;
        const entry = seen.get(id) ?? { clip: base.clip, theirs, yours, runs: 0 };
        entry.runs++;
        seen.set(id, entry);
      }
    }
  }
  return [...seen.values()];
}

function wrongSection(c: Comparison): string {
  const groups: Array<{ name: string; spots: Spot[]; runs: number }> = c.setups.map((s) => ({ name: SETUP_CONFIG[s].name, spots: wrongSpots(c, s), runs: c.runs }));
  if (c.setups.includes("D")) groups.push({ name: "ElevenLabs + word list, no Gemini", spots: wrongSpots(c, "keyterms"), runs: 1 });
  return groups
    .map(({ name, spots, runs }) => {
      const rows = spots
        .map((s) => `<tr><td class="n">${esc(clipName(s.clip))}</td><td class="my">${s.theirs}</td><td class="my">${s.yours}</td><td class="cell">${s.runs}/${runs}</td></tr>`)
        .join("");
      const table = spots.length
        ? `<div class="scroll"><table><thead><tr><th>Clip</th><th>It wrote</th><th>Yours</th><th>Runs</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p class="none">None.</p>`;
      return `<details><summary>${esc(name)}: ${spots.length} different wrong changes</summary>${table}</details>`;
    })
    .join("");
}

function decoyLine(c: Comparison): string {
  const found: string[] = [];
  for (const s of c.setups) {
    const words = c.results.filter((r) => r.setup === s).flatMap((r) => r.decoys ?? []);
    if (words.length) found.push(`${s}: ${esc(words.join(", "))}`);
  }
  const keyterm = c.clips.flatMap((b) => keytermDraftOf(b)?.decoys ?? []);
  if (keyterm.length) found.push(`ElevenLabs + list: ${esc(keyterm.join(", "))}`);
  return found.length ? found.join(" · ") : "none, in any run.";
}

const CSS = `
:root{--bg:#f7f6f2;--card:#fff;--fg:#1c1b19;--muted:#6a665f;--line:#e3dfd6;--good:#17663a;--good-bg:#dcf2e3;--mid:#7a5500;--mid-bg:#fbefd0;--bad:#a8201a;--bad-bg:#fbe3df;--off:#f9c9c2;--hi:#eef3ff}
@media (prefers-color-scheme: dark){:root{color-scheme:dark;--bg:#141417;--card:#1c1c20;--fg:#ebeae6;--muted:#a09c94;--line:#2d2d33;--good:#6fd39a;--good-bg:#16301f;--mid:#e8b955;--mid-bg:#352a10;--bad:#ff8f80;--bad-bg:#3d1d19;--off:#5e2620;--hi:#1f2533}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:28px 20px 72px}
h1{font-size:26px;margin:0 0 6px}
h2{font-size:19px;margin:0 0 10px}
.lede{color:var(--muted);max-width:820px;margin:0 0 22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px 22px;margin:0 0 22px}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid var(--line)}
th{font-size:12px;font-weight:600;color:var(--muted);white-space:nowrap}
tr:last-child td{border-bottom:0}
tr.setup td{background:var(--hi)}
td.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td.n{color:var(--muted);white-space:nowrap}
td.cell{text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:600}
td.cell.all{color:var(--good);background:var(--good-bg)}
td.cell.some{color:var(--mid);background:var(--mid-bg)}
td.cell.nil{color:var(--muted)}
.about{display:block;color:var(--muted);font-size:12px;font-weight:400;max-width:440px}
.of{color:var(--muted);font-size:12px}
.warn{color:var(--bad);font-size:12px}
.my{font-family:"Myanmar Sangam MN","Noto Sans Myanmar","Padauk","Myanmar MN",sans-serif;font-size:17px;line-height:2.05}
mark{color:inherit;border-radius:3px;padding:0 1px}
mark.off{background:var(--off)}
details{margin-top:10px}
summary{cursor:pointer;color:var(--muted);font-size:14px}
.none{color:var(--muted)}
.terms{color:var(--muted);font-size:13px}
.terms b{color:var(--bad);font-weight:600}
`;

export function renderComparePage(c: Comparison): string {
  const ids = c.clips.map((b) => clipName(b.clip));
  const range = ids.length > 2 ? `${ids[0]}–${ids.at(-1)}` : ids.join(", ");
  const totalFixes = c.clips.reduce((sum, b) => sum + b.set.fixes.length, 0);
  const totalEnglish = c.clips.reduce((sum, b) => sum + b.set.fixes.filter((f) => f.english).length, 0);

  const summary = [
    summaryRow("ElevenLabs draft, no Gemini", "Where every setup starts, except D.", draftStats(c.clips, (b) => b.draft), totalFixes, totalEnglish, false),
    ...(c.setups.includes("D")
      ? [summaryRow("ElevenLabs + word list, no Gemini", "Setup D's draft: ElevenLabs given the word list as keyterms.", draftStats(c.clips, keytermDraftOf), totalFixes, totalEnglish, false)]
      : []),
    ...c.setups.map((s) => summaryRow(SETUP_CONFIG[s].name, SETUP_CONFIG[s].about, setupStats(c, s), totalFixes, totalEnglish, true)),
  ].join("");

  const perClip = c.clips
    .map((base) => {
      const keyLength = Math.max(1, base.set.key.chars.length);
      const kd = keytermDraftOf(base);
      const cells = c.setups.map((s) => {
        const stats = setupStats(c, s, [base]);
        const r = errorRange(c, s, base);
        const spread = r && r[1] - r[0] > 0.0005 ? ` <span class="of">${pct(r[0])}–${pct(r[1])}</span>` : "";
        return `<td class="num"><b>${pct(stats.errorRate)}</b>${spread}</td>`;
      });
      const keytermCell = c.setups.includes("D") ? `<td class="num">${kd ? pct(kd.check.errors / keyLength) : "–"}</td>` : "";
      return `<tr><td>Clip ${esc(clipName(base.clip))}</td><td class="num">${pct(base.draft.check.errors / keyLength)}</td>${keytermCell}${cells.join("")}</tr>`;
    })
    .join("");

  const listTerms = c.wordList.map((t) => (c.decoys.includes(t) ? `<b>${esc(t)}</b>` : esc(t))).join(", ");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Before and after</title><style>${CSS}</style></head><body><div class="wrap">
<h1>Before and after the fixes, clips ${esc(range)}</h1>
<p class="lede">Gemini ${esc(c.model.replace(/^gemini-/, ""))}, listening to the audio, corrects the ElevenLabs draft; every result is scored against your answer keys. Each setup ran ${c.runs} times per clip, because Gemini answers differently each run. "Wrong" counts spots where the draft was right and the setup made it wrong.</p>
<div class="card"><h2>Totals</h2><div class="scroll"><table><thead><tr><th>Setup</th><th>Errors</th><th>Your fixes made, per run</th><th>English-word fixes, per run</th><th>Wrong changes, per run</th><th>Decoys added</th><th>Time per clip</th></tr></thead><tbody>${summary}</tbody></table></div></div>
<div class="card"><h2>Error rate per clip</h2><div class="scroll"><table><thead><tr><th>Clip</th><th>Draft</th>${c.setups.includes("D") ? "<th>Draft + list</th>" : ""}${c.setups.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${perClip}</tbody></table></div><p class="none">Mean over the runs; the small range is the best and worst run.</p></div>
<div class="card"><h2>Your English-word fixes</h2><p class="none">How many runs made each fix exactly. Red marks what differs between the draft and your key.</p>${fixMatrix(c, true)}</div>
<div class="card"><h2>All your fixes</h2>${fixMatrix(c, false)}</div>
<div class="card"><h2>Wrong changes where the draft was right</h2><p class="none">Red marks what differs from your key. The same change in several runs is listed once.</p>${wrongSection(c)}</div>
<div class="card"><h2>Word list (setups C and D)</h2><p class="terms">${listTerms}</p><p class="none">Built from the English words and names in your answer keys, as if you had said them in earlier entries; this is the best case. <b>Bold</b> words are decoys you never said. Decoys that appeared: ${decoyLine(c)}</p></div>
</div></body></html>
`;
}
