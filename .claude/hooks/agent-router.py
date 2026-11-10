"""PreToolUse hook on the Agent tool: token saving model routing for Claude Code.

1. Blocks forks (a fork copies the whole conversation into the agent).
2. Every agent (Opus AND Sonnet): effort capped at xhigh unless the description carries
   [max] (put it there only when you really want max).
3. Auto escalation per part (same type + description, retry/action words ignored):
   2nd try on Sonnet runs at xhigh effort, 3rd try runs on Opus.
4. Logs every agent call (time, type, model, effort, description) to state/agent-log.tsv.
"""
import json, os, re, sys, time

STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "state")
RETRY_WORDS = (r"\b(retry|again|redo|rerun|re-run|fix|fixes|second|third|attempt|another|new|v\d+|take \d+|round \d+"
               r"|render|rerender|re-render|make|build|rebuild|create|update|edit|improve|polish|try|finish)\b")


def out(decision=None, reason=None, updated=None, context=None):
    spec = {"hookEventName": "PreToolUse"}
    if decision:
        spec["permissionDecision"] = decision
    if reason:
        spec["permissionDecisionReason"] = reason
    if updated is not None:
        spec["updatedInput"] = updated
    if context:
        spec["additionalContext"] = context
    print(json.dumps({"hookSpecificOutput": spec}))
    sys.exit(0)


def agent_model(cwd, kind):
    """Model named in the agent's frontmatter, '' when none or not a project agent."""
    for base in (os.path.join(cwd or ".", ".claude", "agents"), os.path.expanduser("~/.claude/agents")):
        p = os.path.join(base, kind + ".md")
        if os.path.isfile(p):
            head = open(p, encoding="utf-8", errors="replace").read(4000)
            m = re.search(r"^model:\s*(\S+)", head, re.M)
            return m.group(1).lower() if m else ""
    return ""


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Agent":
        sys.exit(0)
    inp = dict(data.get("tool_input") or {})
    kind = inp.get("subagent_type") or "general-purpose"
    desc = inp.get("description") or ""
    os.makedirs(STATE, exist_ok=True)

    if kind == "fork":
        out("deny", "No forks: a fork copies this whole conversation. "
                    "Spawn a fresh agent with a short self-contained brief instead.")

    notes, changed = [], False
    # escalation counter, per session
    key = kind + "|" + re.sub(r"\s+", " ", re.sub(RETRY_WORDS, " ", desc.lower())).strip(" -:#")
    sf = os.path.join(STATE, "calls-%s.json" % (data.get("session_id") or "nosession"))
    try:
        calls = json.load(open(sf, encoding="utf-8"))
    except Exception:
        calls = {}
    prior = calls.get(key, 0)
    calls[key] = prior + 1
    json.dump(calls, open(sf, "w", encoding="utf-8"))

    model = (inp.get("model") or agent_model(data.get("cwd"), kind) or "sonnet").lower()
    # No agent above xhigh unless you ask ([max] in the description), Opus and Sonnet alike
    if inp.get("effort") == "max" and "[max]" not in desc.lower():
        inp["effort"] = "xhigh"
        changed = True
        notes.append("Effort capped at xhigh (max only on request; put [max] in the description).")
    if prior == 1 and "opus" not in model and kind != "Explore" and inp.get("effort") not in ("xhigh", "max"):
        inp["effort"] = "xhigh"
        changed = True
        notes.append("Second attempt at '%s' with %s: running Sonnet at xhigh effort. A third attempt goes to Opus."
                     % (desc, kind))
    if prior >= 2 and "opus" not in model and kind != "Explore":
        inp.pop("effort", None) if inp.get("effort") == "max" else None
        inp["model"] = "opus"
        model = "opus (escalated)"
        changed = True
        notes.append("Escalated to Opus: attempt %d at '%s' with %s. If it still fails, take this part over "
                     "yourself instead of re-delegating." % (prior + 1, desc, kind))

    with open(os.path.join(STATE, "agent-log.tsv"), "a", encoding="utf-8") as log:
        log.write("\t".join([time.strftime("%Y-%m-%d %H:%M"), kind, model, inp.get("effort") or "-", desc]) + "\n")

    if changed:
        out("allow", "; ".join(notes), updated=inp, context=" ".join(notes))
    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)  # never block an agent call because the router broke
