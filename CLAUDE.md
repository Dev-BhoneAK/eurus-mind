# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Current state

This repo is documents (a PRD, architecture spec, tech-stack list and design system, plus four mockups in `design/`) and the finished **spike** in `spike/`: a Node 24 tool that runs the speech-to-text → correction → filing pipeline on voice clips and scores it against hand-made answer keys. There is no Expo app, no `src/`, no `supabase/` yet. The Claude workflow is in place: path-scoped rules, hooks, agents and skills in `.claude/`, and the PR review in `.github/workflows/claude-review.yml`. `.mcp.json` waits for the Supabase dev project.

Phase 0 is closed. The pipeline is decided (ElevenLabs Scribe `scribe_v2`, Gemini correction as a checked edit list, Gemini filing; `docs/decisions/0001-speech-and-correction-stack.md`) and its result shape is frozen as `PipelineResultSchema` in `spike/src/contract.ts`. The spike stays as the evaluation harness: no pipeline change ships without a before/after on the answer keys. Next is scaffolding per `docs/tech-stack.md` §2–4 (Expo app + Supabase project). Settle how `process` returns (architecture §14) before writing the first Edge Function: the pipeline takes about 74 s, not the PRD's 10 s.

## What this is

Eurus Mind: voice-first daily record. Expo (React Native) + Supabase, Android first, PWA second. Press record, speak up to 60s, get back a transcript, 1–3 topic tags, extracted expenses, and a proposed reminder — all shown for confirmation before anything is saved or scheduled.

## Read before writing code

`docs/` and the images in `design/` are gitignored: they exist only on the owner's machine. In a fresh clone, CI or a cloud session they are missing, and this file plus `.claude/` carry the rules.

- `docs/prd.md` — users, principles, the topics-and-actions content model, V1 feature list, what's explicitly out of scope, definition of done
- `docs/architecture.md` — system diagram, stack decisions and why, API contract, SQL schema, AI pipeline contract, quota mechanics, billing/entitlement flow, migration path off Supabase
- `docs/tech-stack.md` — exact packages, Android manifest permissions, env vars, EAS commands, repo layout, build order
- `docs/design.md` — the "Lamplight" design system: colour tokens, type scale, component and screen specs. Wins on anything visual.
- `docs/ai-workflow.md` — why the `.claude/` setup (rules, hooks, agents, skills, CI) looks the way it does. The files in `.claude/` are the source of truth.

## Non-negotiable architecture rules

These hold regardless of what's scaffolded yet:

1. The app never calls Supabase or an AI provider directly. Everything goes through a thin API layer (`src/api/` client-side, Supabase Edge Functions / later NestJS server-side).
2. No Supabase SDK import outside `src/api/`. No vendor key (Gemini, speech, Play) in any client bundle, including the web/PWA build.
3. Quota, entitlement and validation are enforced in endpoint code, not only in RLS policies. RLS is a second line of defence.
4. Database changes are plain SQL migrations in `supabase/migrations/`, one change per file, timestamp-prefixed. Never hand-edit the schema or an applied migration.
5. Platform-specific code (recorder, notifications, billing) lives behind a shared interface with `*.native.ts` / `*.web.ts` implementations. No `Platform.OS` branching inside features.
6. Styling comes from `src/ui/theme.ts` tokens (see `docs/design.md`). No hard-coded hex values.
7. Topics (money/feelings/work/health/ideas/other) are a fixed list, AI-guessed, silently correctable — wrong is a minor annoyance. Actions (expense, reminder) always require an explicit confirm step before saving — wrong is a trust-breaking bug. Never auto-schedule a reminder or auto-save an amount without the user seeing it first.
8. Reminders are scheduled **on-device** (`expo-notifications`/`expo-calendar`); the server stores them so they survive a reinstall but never delivers them.
9. The entitlement check (`pro` or not) is always server-side; the client never decides who is Pro, and checks `entitlement === 'pro'`, never a specific product id.

## Scope discipline

If a request isn't in the V1 feature list (`docs/prd.md` §6) or is explicitly listed out-of-scope (§10 — e.g. AI advice, free-typed tags, search, photo attachments, weekly/monthly reminder repeats, iOS native, Stripe on web), say so before building it. V1 only captures and files; anything that interprets the user's life is V2.

## Commands

The spike (Node >= 24), from `spike/`: `npm run typecheck`, `npm test`, and the evaluation tools `npm run transcribe`, `evaluate`, `compare`, `two-step`. The tools call paid APIs (`two-step` costs about $0.035 per clip, `compare` several times that), so ask before running one. Never delete `spike/out/scribe-*.jsonl`: it is the only copy of the raw drafts the answer keys were made from.

Once the Expo app is scaffolded, the project is expected to use `npm run typecheck`, `npm run lint`, `npm test`, and `npx supabase db push` for migrations (ask before running the last one), per `docs/ai-workflow.md` §3–4. Update this section once the app's `package.json` exists with its actual script names.

## Definition of done for any task

Match it against `docs/prd.md` §11. For code changes specifically: typecheck passes, lint passes, tests pass, and the command output is shown as evidence — don't report "done" without having run the commands.

## Security gate (before every commit)

- Before any `git commit`, stage the changes and run the `security-gate` skill. It reviews every uncommitted change (staged, unstaged, untracked) against OWASP Top 10:2025, the OWASP API/Mobile/LLM Top 10 lists, and the project's security rules, and records a pass only when no Critical or High finding remains.
- `.claude/hooks/security-gate.sh` (a PreToolUse hook) blocks `git commit` unless the recorded pass matches the exact current working-tree state. Any edit or `git add` after the pass needs a new review. Commit in its own command, not chained after edits.
- The same hook refuses anything that would skip or disable the git hook (`--no-verify`, `-n` on a commit, `core.hooksPath` changes, ad-hoc commit aliases) and any Edit/Write inside `.git/`. If the user really wants one of those, they run it themselves.
- `.githooks/pre-commit` runs the same check on every commit, including ones made in a terminal or the IDE. It lets `git commit -a` and pathspec commits through only when every committed file matches what was reviewed. Enable it once per clone with `git config core.hooksPath .githooks`.
- Only the skill runs `security-gate.sh record`, as its final step after a genuine PASS. Never write the pass marker any other way.
- New security rules go in `.claude/skills/security-gate/SKILL.md` (project rules) or `checklist.md` (general checks).

## Model routing (saves tokens)

- Every agent in `.claude/agents/` carries its own `model:` and `effort:` in frontmatter. `code-reviewer` and `security-reviewer` are judgment roles and run on Sonnet at `effort: high`; `explorer` is a lookup role and runs on Haiku at `effort: medium`.
- Escalation is automatic: `.claude/hooks/agent-router.py` (a `PreToolUse` hook on the `Agent` tool) counts calls per agent type + task description, ignoring retry words (retry, fix, again, v2, etc.). The 2nd attempt at the same task runs the agent's own model at `xhigh` effort; the 3rd switches to Opus. If Opus fails too, do that part yourself — never rerun the whole task a 4th time.
- Reuse the same task description when retrying so the hook can count it.
- No agent runs above `xhigh` effort unless its description carries `[max]`.
- Forks are blocked by the same hook (a fork copies this whole conversation into the agent) — spawn a fresh agent with a short, self-contained brief instead.
- `.claude/hooks/state/agent-log.tsv` logs every agent call (time, type, model, effort, description); it's gitignored.

## Style

- TypeScript strict, no `any`. Validate external input (API payloads, model output) with zod.
- Small files, one responsibility. Prefer pure functions for anything unit-testable.
- Comments explain why, not what.
