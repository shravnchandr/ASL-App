"""Evaluate the ASL translation pipeline against real Gemini models.

Runs the production pipeline (python_code/asl/pipeline.py) on 31 phrases that cover
every grammar rule in its prompt (wh-word and negation at the end, time first,
conditionals), numbers (quantities, ages, money, years in two parts, phone digits
spelled), fingerspelled names (one token for multi-word places), verified-sign
grounding, dropped function words, and beginner descriptions without handshape
codes. Prints one line per phrase and a summary; writes every answer to a JSONL file.

Run it before changing the model, the fallbacks or the prompt. It needs a real key
and uses about 31-40 requests of the model's daily quota, so it is not part of CI:

    GOOGLE_API_KEY=... uv run python scripts/eval_pipeline.py                    # the configured models
    GOOGLE_API_KEY=... uv run python scripts/eval_pipeline.py gemini-3.1-flash-lite  # one model, no fallback
    ... --out results.jsonl --pace 4.5     # seconds between phrases (free tier: ~15 requests/minute)

November 2026 baseline: gemini-3.1-flash-lite and gemini-3.5-flash-lite each 31/31
phrases with every check passed. 3.1: median 2.4 s on every run; 3.5: 1.6 s, and
9 s when Google was busy (hence 3.1 first, 3.5 as the fallback).
"""

import argparse
import contextlib
import io
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from python_code.asl.pipeline import FALLBACK_MODELS, MODEL_NAME, build_asl_graph  # noqa: E402

FUNCTION_WORDS = {"A", "AN", "THE", "IS", "ARE", "AM", "WAS", "WERE", "TO", "BE", "OF"}


def toks(gloss):
    return gloss.upper().replace(",", " ").replace(".", " ").replace("?", " ").split()


def ends(word):
    return lambda g, s: toks(g)[-1].strip("?") == word, f"ends with {word}"


def starts(word):
    return lambda g, s: toks(g)[0] == word, f"starts with {word}"


def has(*words):
    return lambda g, s: all(w in toks(g) for w in words), "has " + " ".join(words)


def has_any(*words):
    return lambda g, s: any(w in toks(g) for w in words), "has one of " + "/".join(words)


def verified(*words):
    def f(g, s):
        by = {x["word"].upper(): x for x in s}
        return all(by.get(w, {}).get("kb_verified") for w in words)
    return f, "verified " + " ".join(words)


def spelled(word, letters):
    def f(g, s):
        return any(x["is_fingerspelled"] and "".join(x["fingerspell_letters"]).upper() == letters for x in s)
    return f, f"fingerspells {letters}"


def not_spelled(word):
    def f(g, s):
        return not any(x["is_fingerspelled"] and word in "".join(x["fingerspell_letters"]) for x in s) and word in toks(g)
    return f, f"{word} as a number sign, not spelled"


def contains_seq(seq):
    return lambda g, s: seq in " ".join(toks(g)), f"contains '{seq}'"


_CUES = {
    "furrow": re.compile(r"\b(furrow\w*|lowered|knit\w*)\b.*\bbrows?\b|\bbrows?\b.*\b(furrow\w*|lowered|down)\b", re.I),
    "raise": re.compile(r"\b(rais\w*|lift\w*)\b.*\bbrows?\b|\bbrows?\b.*\b(rais\w*|up)\b", re.I),
}
_UNSTATED = re.compile(r"\b((?<!yes/)no|not|never|without|don'?t|avoid|if)\b", re.I)  # "yes/no" isn't a negation


def _says(cue, text):
    """Some clause states the cue, not negated or conditional ("never furrow…" doesn't count)."""
    return any(_CUES[cue].search(c) and not _UNSTATED.search(c) for c in re.split(r"[;.]", text.replace("eyebrow", "brow")))


def question_face(cue):
    """Every sign of the question states its facial grammar, and none states the opposite."""
    other = "raise" if cue == "furrow" else "furrow"
    return (
        (lambda g, s: all(_says(cue, x["non_manual_markers"]) and not _says(other, x["non_manual_markers"]) for x in s)),
        f"every sign has '{cue}' brows, none '{other}'",
    )


def no_neg_before_verb():
    return lambda g, s: toks(g)[-1] in ("NOT", "NEVER", "NONE", "CAN'T", "CANNOT", "NOT-YET"), "negation at the end"


CASES = [
    ("What is your name?", [ends("WHAT"), question_face("furrow")]),
    ("Where do you live?", [ends("WHERE"), question_face("furrow")]),
    ("Why are you late?", [ends("WHY"), question_face("furrow")]),
    ("Are you hungry?", [has("YOU", "HUNGRY"), verified("HUNGRY"), question_face("raise")]),
    ("Have you decided where to go?", [question_face("raise")]),  # an embedded wh-word: still yes/no
    ("I don't understand", [no_neg_before_verb()]),
    ("She never eats vegetables", [no_neg_before_verb()]),
    ("Tomorrow I will go to school", [starts("TOMORROW"), verified("TOMORROW", "SCHOOL")]),
    ("I will see you tomorrow", [starts("TOMORROW")]),
    ("I was sick yesterday", [starts("YESTERDAY"), verified("YESTERDAY")]),
    ("If it rains, we will stay home", [starts("IF"), verified("HOME")]),
    ("I have 3 brothers", [not_spelled("3")]),
    ("My phone number is 617 555 0199", [spelled("617", "617"), spelled("0199", "0199")]),
    ("I was born in 1998", [contains_seq("19 98")]),
    ("She is 30 years old", [not_spelled("30")]),
    ("It costs $20", [has("20", "DOLLAR")]),
    ("My name is Shravan", [spelled("SHRAVAN", "SHRAVAN")]),
    ("I live in New York City", [spelled("NEW-YORK-CITY", "NEWYORKCITY")]),
    ("I work at Google", [spelled("GOOGLE", "GOOGLE")]),
    ("Thank you", [verified("THANK-YOU")]),
    ("Hello, how are you?", [verified("HELLO"), ends("HOW"), question_face("furrow")]),
    ("I want water", [verified("WANT", "WATER")]),
    ("Where is the bathroom?", [verified("BATHROOM"), ends("WHERE")]),
    ("Good morning", [verified("GOOD", "MORNING")]),
    ("I am a teacher", [has("TEACHER")]),
    ("The cat is on the table", [has("CAT", "TABLE")]),
    ("I have already eaten", [has_any("FINISH", "ALREADY")]),
    ("Please help me", [verified("PLEASE")]),
    ("My mother is happy", [verified("MOTHER", "HAPPY")]),
    ("I need to go to the hospital tomorrow", [starts("TOMORROW"), verified("NEED", "HOSPITAL")]),
    ("I'm sorry, I can't come to your party", [verified("SORRY"), has_any("NOT", "CAN'T", "CANNOT")]),
    ("How are you? The weather is nice today.", [has("WEATHER", "TODAY")]),
]


def general_checks(gloss, signs):
    """Checks every answer must pass."""
    out = []
    t = toks(gloss)
    out.append((not (FUNCTION_WORDS & set(t)), "no English function words"))
    out.append((len(signs) == len(gloss.split()), "one sign per gloss"))
    full = all(x["simple_description"].strip() and x["hand_shape"].strip() and x["movement"].strip() for x in signs)
    out.append((full, "every sign fully described"))
    jargon = any(re.search(r"\b[A-Z0-9]\s*-?\s*hand ?shape", x["simple_description"]) for x in signs)
    out.append((not jargon, "no handshape codes in simple_description"))
    pron = [x for x in signs if x["word"].upper() == "I"]
    out.append((all(not x["is_fingerspelled"] and "pinky" not in x["simple_description"].lower() for x in pron), "pronoun I is a point, not the letter"))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("models", nargs="*", help="model, then fallbacks (default: the configured ones)")
    ap.add_argument("--out", default="eval_results.jsonl")
    ap.add_argument("--pace", type=float, default=4.5, help="seconds between phrases")
    args = ap.parse_args()
    if not os.environ.get("GOOGLE_API_KEY"):
        print("Set GOOGLE_API_KEY", file=sys.stderr)
        return 2
    models = args.models or [MODEL_NAME, *FALLBACK_MODELS]
    graph = build_asl_graph(None, models[0], time_budget_s=55, fallback_models=models[1:])
    print(f"models: {models}")

    rows = []
    with open(args.out, "w") as f:
        for english, checks in CASES:
            start = time.time()
            buf = io.StringIO()
            row = {"english": english}
            with contextlib.redirect_stdout(buf):
                out = graph.invoke({"english_input": english})
            if out.get("error"):
                row.update(ok=False, error=out["error"][:200])
            else:
                gloss = out["grammar_plan"].asl_gloss_order
                signs = [s.model_dump() for s in out["final_output"].signs]
                results = [(fn(gloss, signs), label) for fn, label in checks] + general_checks(gloss, signs)
                row.update(ok=True, model=out["model"], gloss=gloss,
                           signs=[{k: s[k] for k in ("word", "kb_verified", "is_fingerspelled", "fingerspell_letters", "simple_description")} for s in signs],
                           checks=[{"pass": bool(p), "check": label} for p, label in results])
            row["seconds"] = round(time.time() - start, 1)
            row["retries"] = buf.getvalue().count("transient error")
            rows.append(row)
            f.write(json.dumps(row) + "\n")
            failed = [c["check"] for c in row.get("checks", []) if not c["pass"]]
            status = "OK " if row["ok"] and not failed else ("ERR" if not row["ok"] else "BAD")
            detail = row.get("gloss") or row.get("error", "")
            print(f"{status} {row['seconds']:5.1f}s {english[:40]:40s} {detail[:55]}" + (f"  FAILED: {'; '.join(failed)}" if failed else ""), flush=True)
            time.sleep(args.pace)

    ok = [r for r in rows if r["ok"]]
    perfect = [r for r in ok if all(c["pass"] for c in r["checks"])]
    secs = sorted(r["seconds"] for r in ok) or [0]
    stats = graph.get_stats()
    print(f"\n{len(ok)}/{len(rows)} answered, {len(perfect)}/{len(rows)} passed every check; "
          f"median {secs[len(secs) // 2]} s, slowest {secs[-1]} s; fallback answers {stats['fallback_answers']}, "
          f"corrective calls {stats['corrective_retries']}; tokens {stats['tokens']}")
    return 0 if len(perfect) == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
