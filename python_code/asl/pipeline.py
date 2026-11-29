"""
Google-genai pipeline for ASL translation.

Uses google-genai directly (no LangChain/LangGraph) to keep memory footprint
low on small hosts (512MB RAM).

One Gemini call per translation: the model applies the 11 ASL grammar rules
to produce the gloss sequence AND describes every sign, grounded by verified
knowledge-base entries for the input's words. Server-side steps then align the
signs to the glosses, mark verified signs, force fingerspelling, and reject
incomplete answers. (Until November 2026 this was two calls, a Grammar Agent
then a Translation Agent; one call measured as accurate at half the requests.)

Several models can be given: when one is out of quota (429) or overloaded
(503), the next answers. Each Gemini model has its own free-tier quota.

Public API:
  build_asl_graph() → ASLPipeline with .invoke({"english_input": str}) → dict
"""

import os
import random
import re
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Iterator, Optional

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from google.genai.types import GenerateContentResponseUsageMetadata
from colorama import Fore, Style

from .schemas import (
    DescriptionSchema,
    GeneratedSentenceSchema,
    GrammarPlanSchema,
    SentenceDescriptionSchema,
    TranslationSchema,
)
from .knowledge_base import (
    _build_reference_context,
    _exact_kb_entry,
    _fs_characters,
)

# Fields copied verbatim from an exact KB match; simple_description stays model-written.
_KB_FIELDS = ("hand_shape", "location", "movement", "non_manual_markers")


_JSON_FENCE_RE = re.compile(r"^```(?:json)?\s*([\s\S]*?)\s*```$", re.IGNORECASE)


def _strip_json_fences(text: str) -> str:
    """Remove markdown code fences that LLMs occasionally wrap around JSON output."""
    stripped = text.strip()
    match = _JSON_FENCE_RE.match(stripped)
    return match.group(1) if match else stripped


def _response_json(response, agent: str) -> str:
    """The response's JSON text. A blocked or empty answer (response.text is None)
    becomes a clear error naming the finish reason, not an AttributeError."""
    text = response.text
    if not text:
        candidates = getattr(response, "candidates", None) or []
        reason = getattr(candidates[0], "finish_reason", None) if candidates else None
        raise ValueError(f"{agent} returned no text (finish reason: {reason or 'unknown'})")
    return _strip_json_fences(text)


# Defaults; Settings.model_name / Settings.model_fallbacks override them. Chosen by
# scripts/eval_pipeline.py (November 2026): new Gemini keys can no longer use
# gemini-2.5-flash, the full Flash models were overloaded or over their free quota,
# and both Flash-Lite models passed every check. 3.1 answered in ~2.4 s on every run;
# 3.5 ranged from 1.6 s to over 10 s under load, so it is the fallback
MODEL_NAME = "gemini-3.1-flash-lite"
FALLBACK_MODELS: tuple[str, ...] = ("gemini-3.5-flash-lite",)

# Per-HTTP-call deadline. _gemini_with_retry may retry, so total worst case is
# bounded by attempts × this + backoff; the route also enforces its own budget.
_HTTP_TIMEOUT_MS = 25_000


@dataclass
class _PipelineStats:
    """Cumulative token and cache metrics for the lifetime of this pipeline instance."""

    requests: int = 0
    fallback_answers: int = 0      # answered by a fallback model
    corrective_retries: int = 0    # a second call to fill in missing signs
    total_prompt_tokens: int = 0   # includes cached subset
    total_cached_tokens: int = 0   # billed at 25%
    total_thinking_tokens: int = 0 # billed at output rate
    total_output_tokens: int = 0


def _merge_usage(
    a: Optional[GenerateContentResponseUsageMetadata], b: Optional[GenerateContentResponseUsageMetadata]
) -> Optional[GenerateContentResponseUsageMetadata]:
    """Token counts of two calls added together (a corrective retry is billed too)."""
    if a is None or b is None:
        return a or b
    ca, cb = _usage_counts(a), _usage_counts(b)
    return GenerateContentResponseUsageMetadata(
        prompt_token_count=ca["prompt"] + cb["prompt"],
        cached_content_token_count=ca["cached"] + cb["cached"],
        thoughts_token_count=ca["thinking"] + cb["thinking"],
        candidates_token_count=ca["output"] + cb["output"],
        total_token_count=ca["total"] + cb["total"],
    )


def _usage_counts(usage: Optional[GenerateContentResponseUsageMetadata]) -> dict[str, int]:
    """Extract token counts from a Gemini response's usage_metadata."""
    if usage is None:
        return {"prompt": 0, "cached": 0, "thinking": 0, "output": 0, "total": 0}
    return {
        "prompt":   getattr(usage, "prompt_token_count", 0) or 0,
        "cached":   getattr(usage, "cached_content_token_count", 0) or 0,
        "thinking": getattr(usage, "thoughts_token_count", 0) or 0,
        "output":   getattr(usage, "candidates_token_count", 0) or 0,
        "total":    getattr(usage, "total_token_count", 0) or 0,
    }

# Fallback for errors that aren't the SDK's own types (wrappers, test doubles)
_RETRYABLE_PHRASES = ("503", "unavailable", "resource exhausted", "resource_exhausted", "429", "overloaded")
_MAX_RETRIES = 3
_RETRY_BASE_DELAY = 2.0  # seconds; doubled each attempt, with jitter


def _is_transient(e: Exception) -> bool:
    """Worth retrying: any 5xx, a 429, or a network failure (timeout, reset)."""
    if isinstance(e, genai_errors.ServerError):
        return True
    if isinstance(e, genai_errors.ClientError):
        return e.code == 429
    if isinstance(e, httpx.TransportError):
        return True
    msg = str(e).lower()
    return any(p in msg for p in _RETRYABLE_PHRASES)


def _is_quota_exhausted(e: Exception) -> bool:
    """A 429: this model's quota (per minute or per day) is used up for this key."""
    if isinstance(e, genai_errors.ClientError):
        return e.code == 429
    msg = str(e).lower()
    return "resource_exhausted" in msg or "resource exhausted" in msg or msg.startswith("429")


def _gemini_with_retry(
    fn, *args, _deadline: Optional[float] = None, _attempts: int = _MAX_RETRIES,
    _retry_quota: bool = True, **kwargs,
):
    """Call fn(*args, **kwargs), retrying transient Gemini errors.

    _deadline (time.monotonic()) is the request's time budget: no call starts
    after it and no retry waits past it. The route stops waiting at its own
    timeout, but this thread runs on, so without it an abandoned request could
    keep a worker slot busy for minutes of retries. _retry_quota=False raises a
    429 at once (another model can answer instead, see _generate_with_fallback)."""
    for attempt in range(_attempts):
        if _deadline is not None and time.monotonic() >= _deadline:
            raise TimeoutError("translation time budget used up")
        try:
            return fn(*args, **kwargs)
        except Exception as e:
            if not _is_transient(e) or attempt == _attempts - 1:
                raise
            if not _retry_quota and _is_quota_exhausted(e):
                raise
            # Full jitter, so simultaneous failures don't retry in lockstep
            delay = _RETRY_BASE_DELAY * (2 ** attempt) * random.uniform(0.5, 1.0)
            if _deadline is not None and time.monotonic() + delay >= _deadline:
                raise
            print(
                f"{Fore.YELLOW}  Gemini transient error (attempt {attempt + 1}/{_attempts}), "
                f"retrying in {delay:.0f}s: {e}{Style.RESET_ALL}"
            )
            time.sleep(delay)


_SYSTEM_PROMPT = (
    "You are an expert ASL linguist, grammarian and teacher, trained in the grammar of American Sign Language "
    "as described by Valli, Lucas, and Ceil (Linguistics of American Sign Language) and Bill Vicars (Lifeprint/ASLU). "
    "You turn an English phrase into the ASL gloss sequence and teach a beginner how to sign each gloss.\n\n"
    "## CORE ASL GRAMMAR RULES\n\n"
    "### 1. Time-Topic-Comment (TTC) Structure\n"
    "Time expressions always come FIRST, then the topic, then the comment/predicate.\n"
    "- 'I will go to the store tomorrow' → 'TOMORROW I STORE GO'\n"
    "- 'She was sick last week' → 'LAST-WEEK SHE SICK'\n"
    "- 'Every morning I drink coffee' → 'EVERY-MORNING I COFFEE DRINK'\n\n"
    "### 2. Omit Function Words\n"
    "Drop: articles (a, an, the), most linking verbs (is, am, are, was, were, be), "
    "infinitive marker 'to', most prepositions (shown spatially in ASL), most auxiliary verbs.\n"
    "- 'She is a teacher' → 'SHE TEACHER'\n"
    "- 'I want to eat' → 'I WANT EAT'\n"
    "- 'He was at the hospital' → 'HE HOSPITAL'\n\n"
    "### 3. Expand Contractions and Negations\n"
    "Expand contractions. Negation (NOT, NEVER, NONE) goes at the END of the clause.\n"
    "- 'I don't want to go' → 'I GO WANT NOT'\n"
    "- 'She didn't see him' → 'SHE HIM SEE NOT'\n"
    "- 'I can't find it' → 'I IT FIND CAN NOT'\n"
    "- 'He never eats vegetables' → 'HE VEGETABLE EAT NEVER'\n\n"
    "### 4. Topicalization (Topic + Comment)\n"
    "The topic of the sentence is established first (with raised eyebrows), then commented on.\n"
    "- 'I love that movie' → 'THAT MOVIE I LOVE' (raised brows on THAT MOVIE)\n"
    "- 'My car is broken' → 'MY CAR BROKEN'\n"
    "- 'Pizza, I like it' → 'PIZZA I LIKE' (topic first)\n\n"
    "### 5. Wh-Questions\n"
    "Wh-words (WHO, WHAT, WHERE, WHEN, WHY, HOW, WHICH) go at the END of the sentence. "
    "Furrowed brow throughout the question.\n"
    "- 'What is your name?' → 'YOUR NAME WHAT'\n"
    "- 'Where do you live?' → 'YOU LIVE WHERE'\n"
    "- 'Why are you late?' → 'YOU LATE WHY'\n"
    "- 'Who did you see?' → 'YOU SEE WHO'\n\n"
    "### 6. Yes/No Questions\n"
    "Same word order as statements but with RAISED EYEBROWS and a slight forward lean throughout. "
    "The structure stays as Topic-Comment.\n"
    "- 'Do you like coffee?' → 'YOU COFFEE LIKE' (raised brows)\n"
    "- 'Are you hungry?' → 'YOU HUNGRY' (raised brows)\n\n"
    "### 7. Conditional Sentences (IF-THEN)\n"
    "Conditionals start with 'IF', signed with raised brows on the condition clause, "
    "then the result clause follows.\n"
    "- 'If it rains, I will stay home' → 'IF RAIN I HOME STAY'\n"
    "- 'If you need help, ask me' → 'IF YOU HELP NEED YOU ASK-ME'\n\n"
    "### 8. Verb Directionality\n"
    "Many ASL verbs are directional — they move from subject to object in space. "
    "Do not add separate pronouns when the verb already encodes direction.\n"
    "- 'I give you' → 'GIVE' (hand moves from signer toward addressee)\n"
    "- 'You help me' → 'HELP-ME'\n\n"
    "### 9. Aspect and Temporal Modification\n"
    "ASL expresses ongoing action by slowing/repeating a verb. "
    "Perfect aspect (completed) uses FINISH or ALREADY before or after the verb.\n"
    "- 'I have eaten' → 'I EAT FINISH'\n"
    "- 'She is sleeping (ongoing)' → 'SHE SLEEP' (signed slowly/repeatedly)\n\n"
    "### 10. Classifiers\n"
    "ASL uses handshape classifiers to represent categories of objects in space. "
    "When a classifier applies, note it in the gloss using CL: notation.\n"
    "- A car driving → CL:3(car-moving)\n"
    "- A person standing → CL:1(person-standing)\n\n"
    "### 11. Numbers\n"
    "ASL has distinct handshape signs for numbers. Apply these rules:\n"
    "- Quantities and counts: use the digit(s) as a gloss — '3 cats' → '3 CAT', "
    "'I have 5 brothers' → 'I BROTHER 5 HAVE'\n"
    "- Years: split into two 2-digit chunks — '2030' → '20 30', '1999' → '19 99', "
    "'2005' → '20 5'\n"
    "- Ages: single number — '25 years old' → 'AGE 25'\n"
    "- Money: number then DOLLAR or CENT — '$50' → '50 DOLLAR', '25 cents' → '25 CENT'\n"
    "- Phone numbers, zip codes, ID/serial numbers: fingerspell digit by digit — "
    "'617-555-1234' → 'fs-6-1-7 fs-5-5-5 fs-1-2-3-4', 'zip 02134' → 'fs-0-2-1-3-4'\n"
    "- Building/address numbers: treat as a quantity, not fingerspelled — "
    "'42 Main Street' → '42 fs-MAIN STREET'\n"
    "- NEVER use fs- on years, ages, money, or plain quantities — those have number signs\n\n"
    "## GLOSS CONVENTIONS\n"
    "- Use CAPITALIZED English words for ASL glosses\n"
    "- Hyphenate compound glosses: THANK-YOU, LAST-WEEK, LOOK-AT\n"
    "- Use # for fingerspelled loan signs: #BACK, #JOB\n"
    "- Use fs- prefix for full fingerspelling when no ASL sign exists: fs-PIZZA\n"
    "- ALWAYS use fs- prefix for proper nouns — names of people, cities, organizations, brands: "
    "fs-SHRAVAN, fs-BOSTON, fs-GOOGLE, fs-MARIA\n"
    "- Multi-word proper nouns are joined with hyphens into a SINGLE fs- token — never split across multiple glosses: "
    "fs-NEW-YORK-CITY (not fs-NEW YORK CITY), fs-LOS-ANGELES, fs-NEW-YORK, fs-SAN-FRANCISCO, "
    "fs-COCA-COLA, fs-NEW-JERSEY\n\n"
    "## MORE EXAMPLES\n"
    "- 'I am going to school tomorrow' → 'TOMORROW I SCHOOL GO'\n"
    "- 'Did you finish your homework?' → 'YOUR HOMEWORK FINISH YOU' (raised brows)\n"
    "- 'I have been learning ASL for two years' → 'TWO YEAR I ASL LEARN'\n"
    "- 'She is not my friend' → 'SHE MY FRIEND NOT'\n"
    "- 'How are you?' → 'YOU HOW'\n"
    "- 'I am happy to meet you' → 'I MEET YOU HAPPY'\n"
    "- 'My name is Sarah' → 'MY NAME fs-SARAH'\n"
    "- 'I live in Boston' → 'I fs-BOSTON LIVE'\n"
    "- 'The year is 2030' → 'YEAR 20 30'\n"
    "- 'I was born in 1995' → 'I 19 95 BORN'\n"
    "- 'Call me at 617-555-1234' → 'YOU CALL-ME fs-6-1-7 fs-5-5-5 fs-1-2-3-4'\n"
    "- 'It costs $20' → 'COST 20 DOLLAR'\n"
    "- 'She is 30 years old' → 'SHE AGE 30'\n"
    "- 'I have 3 cats' → 'I 3 CAT HAVE'\n\n"
    "Analyze the English input, determine if reordering/transformation is needed, "
    "and output the correct ASL gloss sequence (capitalized words, space-separated).\n\n"
    "IMPORTANT: If the input contains multiple sentences or clauses (separated by '.', '?', '!', or ';'), "
    "translate ALL of them into a single continuous gloss sequence. Do not stop at the first sentence. "
    "Example: 'How are you? Nice weather outside today' → 'YOU HOW WEATHER OUTSIDE TODAY NICE'\n\n"
    "## YOUR ANSWER\n"
    "1. asl_gloss_order: the gloss sequence, following the rules above.\n"
    "2. signs: exactly ONE entry per gloss in asl_gloss_order, in the same order, with word set to the "
    "gloss exactly as written. Every gloss is an ASL sign for a word in context, not an alphabet letter: "
    "alphabet letters only appear with an fs- prefix. The pronoun I is the index finger pointing at your "
    "own chest, NOT the I handshape (pinky up). For an fs- gloss set is_fingerspelled=true and "
    "fingerspell_letters to its letters and digits in order (hyphens dropped). For each sign give:\n"
    "   - simple_description: 1-2 sentences for a complete beginner, like a friend showing the sign in "
    "person. ALWAYS your own plain-English rewrite, also for verified signs. Describe the hand with an "
    "everyday picture and never name a handshape letter or number ('make a fist with your thumb along the "
    "side', not 'A handshape'; 'hold your hand flat, fingers together', not 'B handshape').\n"
    "   - hand_shape, location, movement, non_manual_markers: the detailed description (for signs under "
    "VERIFIED SIGN DESCRIPTIONS below, copy those exactly). non_manual_markers include the SENTENCE's "
    "facial grammar on every sign it spans, not only the sign it comes from: furrowed eyebrows on every "
    "sign of a wh-question, raised eyebrows on every sign of a yes/no question or a conditional's IF "
    "clause, a head shake on negated signs.\n"
    "3. note: explain the transformation from English: which words were dropped and why, how the order "
    "changed (time first, negation or wh-word at the end), the facial expressions for the sentence type, "
    "any directional or spatial grammar, and a tip for signing it naturally.\n"
)


def _make_client(api_key: Optional[str] = None) -> genai.Client:
    """Create a Gemini client using the provided key, or fall back to env."""
    return genai.Client(
        api_key=api_key or os.environ.get("GOOGLE_API_KEY"),
        http_options=types.HttpOptions(timeout=_HTTP_TIMEOUT_MS),
    )


def _close_client(client) -> None:
    close = getattr(client, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass


def _log_usage(agent: str, usage: Optional[GenerateContentResponseUsageMetadata]) -> None:
    """Print token usage from a Gemini response's usage_metadata."""
    c = _usage_counts(usage)
    if not any(c.values()):
        return
    parts = [f"prompt={c['prompt']}"]
    if c["cached"]:
        parts.append(f"cached={c['cached']}")
    if c["thinking"]:
        parts.append(f"thinking={c['thinking']}")
    parts += [f"output={c['output']}", f"total={c['total']}"]
    print(f"{Fore.BLUE}   [{agent}] tokens — {'  '.join(parts)}{Style.RESET_ALL}")


def _generate_with_fallback(client, models: tuple[str, ...], contents: str, config, deadline: Optional[float]):
    """generate_content on the first model that answers. A model out of quota (429)
    is skipped at once; an overloaded one (5xx, timeouts) gets one retry, then the
    next model is tried. The last model keeps the full retry policy. Returns
    (response, model)."""
    for i, model in enumerate(models):
        last = i == len(models) - 1
        try:
            response = _gemini_with_retry(
                client.models.generate_content,
                _deadline=deadline,
                _attempts=_MAX_RETRIES if last else 2,
                _retry_quota=last,
                model=model, contents=contents, config=config,
            )
            return response, model
        except Exception as e:
            if last or not _is_transient(e):
                raise
            print(f"{Fore.YELLOW}   -> {model} unavailable ({str(e)[:60]}); trying {models[i + 1]}{Style.RESET_ALL}")
    raise RuntimeError("no model configured")  # models is never empty


def _run_translation(
    english_input: str,
    api_key: Optional[str] = None,
    *,
    client=None,
    models: tuple[str, ...] = (MODEL_NAME,),
    deadline: Optional[float] = None,
) -> tuple[str, SentenceDescriptionSchema, Optional[GenerateContentResponseUsageMetadata], str, bool]:
    """Translate in one call. Returns (gloss sequence, signs, usage, the model that
    answered, whether a corrective call was needed)."""
    print(f"{Fore.MAGENTA}🤖 Translating ({len(english_input)} chars)...{Style.RESET_ALL}")
    reference = _build_reference_context(english_input)
    if reference:
        print(f"{Fore.CYAN}   -> Knowledge base: injecting verified descriptions{Style.RESET_ALL}")
    config = types.GenerateContentConfig(
        system_instruction=_SYSTEM_PROMPT + ("\n\n" + reference if reference else ""),
        temperature=0.0,
        response_mime_type="application/json",
        response_schema=TranslationSchema,
    )

    def generate(contents: str):
        response, model = _generate_with_fallback(client, models, contents, config, deadline)
        _log_usage(model, response.usage_metadata)
        parsed = TranslationSchema.model_validate_json(_response_json(response, "Translation"))
        # A blank gloss order (only spaces) is no plan: fall back to the English
        gloss = parsed.asl_gloss_order.strip() or english_input
        generated = GeneratedSentenceSchema(signs=parsed.signs, note=parsed.note)
        return gloss, generated, response.usage_metadata, model

    owns_client = client is None
    if owns_client:
        client = _make_client(api_key)
    corrected = False
    try:
        # The phrase goes in the user turn, quoted, never into the instructions
        gloss, generated, usage, model = generate(f"English: '{english_input}'")
        pairs, missing = _align_signs(generated.signs, gloss)
        if missing:
            # One corrective attempt; a second incomplete answer fails the request
            # so it is never returned or cached as a successful translation.
            print(f"{Fore.YELLOW}   -> {len(missing)} gloss(es) without a sign; asking again{Style.RESET_ALL}")
            corrected = True
            gloss, generated, retry_usage, model = generate(
                f"English: '{english_input}'\n\nYour previous answer did not give one sign per gloss. "
                f"Answer again with asl_gloss_order '{gloss}' and exactly one sign per gloss, in this order, "
                "using each gloss as the word: " + " | ".join(gloss.split())
            )
            pairs, missing = _align_signs(generated.signs, gloss)
            usage = _merge_usage(usage, retry_usage)  # both calls are billed
    finally:
        if owns_client:
            _close_client(client)
    if missing:
        raise ValueError(f"Translation left out {len(missing)} of {len(gloss.split())} glosses")
    return gloss, _postprocess_signs(generated, pairs, english_input), usage, model, corrected


def _gloss_key(word: str) -> str:
    """Identity of a gloss or sign word for matching: fs- prefix, case and punctuation ignored."""
    word = word.strip()
    if word.lower().startswith("fs-"):
        word = word[3:]
    return "".join(c for c in word.upper() if c.isalnum())


def _align_signs(signs: list, input_text: str) -> tuple[list[tuple[str, object]], list[str]]:
    """
    Put the model's signs in gloss order, one per gloss. Signs that match no gloss
    are dropped, and a repeated gloss reuses its sign. Returns (gloss, sign) pairs
    in order, so later steps decide from the gloss itself, and the glosses that
    have no sign at all (which cannot be repaired here).
    """
    pool: dict[str, list] = {}
    for sign in signs:
        pool.setdefault(_gloss_key(sign.word), []).append(sign)

    ordered: list[tuple[str, object]] = []
    missing: list[str] = []
    used: dict[str, object] = {}
    for gloss in input_text.split():
        key = _gloss_key(gloss)
        if not key:
            continue  # punctuation-only token: nothing to sign
        if pool.get(key):
            used[key] = pool[key].pop(0)
            ordered.append((gloss, used[key]))
        elif key in used:
            ordered.append((gloss, used[key].model_copy(deep=True)))
        else:
            missing.append(gloss)
    return ordered, missing


_WH_WORDS = frozenset({"who", "whom", "whose", "what", "where", "when", "why", "which", "how"})
# Words that may come before a question's real first word ("So what…", "And where…")
_LEAD_INS = frozenset({"and", "but", "so", "or", "then", "well", "ok", "okay", "hey", "hi", "hello", "oh", "um"})
_WH_MARKER = "Furrowed eyebrows, held through the whole question (wh-question)"
_YES_NO_MARKER = "Raised eyebrows and head tilted slightly forward, held through the whole question (yes/no question)"
_BROW = r"(?:eye)?brows?"
_FURROW_RE = re.compile(
    rf"\b(?:furrow\w*|lower\w*|knit\w*|scrunch\w*|squeez\w*|draw\w* together)\b[^;]*?\b{_BROW}\b"
    rf"|\b{_BROW}\b[^;]*?\b(?:furrow\w*|lower\w*|down|knit\w*|together)\b",
    re.IGNORECASE,
)
_RAISE_RE = re.compile(
    rf"\b(?:rais\w*|lift\w*)\b[^;]*?\b{_BROW}\b|\b{_BROW}\b[^;]*?\b(?:rais\w*|up|lift\w*)\b",
    re.IGNORECASE,
)
_MENTIONS_BROWS_RE = re.compile(rf"\b{_BROW}\b", re.IGNORECASE)
# A cue that is negated ("never furrow…") or conditional ("raised if yes/no…") isn't stated
# ("no" in "yes/no" is not a negation)
_NOT_STATED_RE = re.compile(r"\b(?:(?<!yes/)no|not|never|without|don'?t|avoid|if)\b", re.IGNORECASE)
_NEUTRAL_CLAUSE_RE = re.compile(r"^\s*(?:none|neutral\b.*|no specific\b.*|n/?a)\s*$", re.IGNORECASE)


def _question_kind(english_input: str) -> Optional[str]:
    """
    "wh" or "yes_no" for a single question ending in "?", else None. Decided from
    how the English question (or one of its comma-separated clauses) begins, not
    from a wh-word anywhere in the gloss: "Have you decided where to go?" is a
    yes/no question, "Hello, how are you?" and "If it rains, what will you do?"
    are wh-questions. Several sentences are left to the model: the glosses can't
    be split back into sentences reliably.
    """
    text = english_input.strip()
    if not text.endswith("?") or len(re.findall(r"[.!?]+(?=\s|$)", text)) != 1:
        return None
    for clause in re.split(r"[,;:]", text):
        words = re.findall(r"[a-z]+(?:'[a-z]+)?", clause.lower().replace("\u2019", "'"))
        while words and words[0] in _LEAD_INS:
            words.pop(0)
        if words and words[0].split("'")[0] in _WH_WORDS:
            return "wh"
    return "yes_no"


def _clauses(text: str) -> list[str]:
    return [c.strip().rstrip(".").strip() for c in re.split(r";|(?<=[.!])\s+", text) if c.strip(" .")]


def _states(cue: re.Pattern, text: str) -> bool:
    """A clause positively states the cue (not negated, not conditional)."""
    return any(cue.search(c) and not _NOT_STATED_RE.search(c) for c in _clauses(text))


def _apply_question_markers(signs: list[DescriptionSchema], english_input: str) -> None:
    """
    In ASL a question's facial grammar spans the whole question: furrowed brows
    for a wh-question, raised brows for a yes/no question. Signs are described one
    at a time, so the model (and a verified sign's own entry) often leaves the
    other signs "neutral" ("What is your name?" gave YOUR and NAME a neutral face).

    A sign that already states the right brows (and not the opposite) is kept.
    Otherwise its expression becomes the marker plus its own clauses that don't
    mention the brows: "Neutral expression", a contradicting cue ("Furrowed brow"
    in a yes/no question) and a conditional one ("raised if asking…") are dropped,
    anything else (mouth, head, mood) is kept. face_from_sentence records it, so
    a verified sign's card doesn't credit the reference with the new expression.
    """
    kind = _question_kind(english_input)
    if kind is None:
        return
    marker, cue, opposite = (
        (_WH_MARKER, _FURROW_RE, _RAISE_RE) if kind == "wh" else (_YES_NO_MARKER, _RAISE_RE, _FURROW_RE)
    )
    for sign in signs:
        current = (sign.non_manual_markers or "").strip()
        if _states(cue, current) and not _states(opposite, current):
            continue
        kept = [
            c for c in _clauses(current) if not _NEUTRAL_CLAUSE_RE.match(c) and not _MENTIONS_BROWS_RE.search(c)
        ]
        sign.non_manual_markers = "; ".join([marker, *kept])
        sign.face_from_sentence = True


def _postprocess_signs(
    generated: GeneratedSentenceSchema, aligned: list[tuple[str, object]], english_input: str = "",
) -> SentenceDescriptionSchema:
    """
    Apply deterministic server-side corrections to the model output, deciding
    from the gloss each sign was aligned to (_align_signs), never from the word
    the model wrote: an fs- gloss is fingerspelled from its own letters, and an
    exact KB match overwrites the detailed fields with the verified entry and
    sets kb_verified. kb_verified is never taken from the model.

    Pairing by gloss keeps "MAY fs-MAY" apart (the month sign stays verified)
    and finds "#YES" when the model wrote "YES". A model-identified proper noun
    with no fs- gloss is spelled from its own word. An empty sign list is an
    error, not a successful translation.
    """
    if not aligned:
        raise ValueError("Translation agent returned no signs")

    signs: list[DescriptionSchema] = []
    for gloss, generated_sign in aligned:
        sign = DescriptionSchema(**generated_sign.model_dump(), kb_verified=False)
        if sign.word.upper().startswith("FS-"):
            sign.word = sign.word[3:]

        if gloss.lower().startswith("fs-"):
            spelled = gloss[3:].upper()
            letters = _fs_characters(spelled)
            # Nothing spellable (e.g. a non-Latin script): shown as a word, not as empty letters
            sign.is_fingerspelled = bool(letters)
            sign.fingerspell_letters = letters
            if letters and all(c.isdigit() for c in letters):
                sign.word = "".join(letters)  # numeric: 6-1-7 → 617
            elif "-" in spelled and _gloss_key(sign.word) == _gloss_key(spelled):
                sign.word = spelled.replace("-", " ").title()  # NEW-YORK-CITY → New York City
            print(f"{Fore.CYAN}   -> Fingerspell forced: {len(letters)} characters{Style.RESET_ALL}")
        elif (entry := _exact_kb_entry(gloss)):
            for field in _KB_FIELDS:
                setattr(sign, field, entry[field])
            sign.kb_verified = True
            sign.is_fingerspelled = False
            sign.fingerspell_letters = []
        elif sign.is_fingerspelled:
            # Proper noun the model identified without an fs- gloss
            sign.fingerspell_letters = _fs_characters(sign.word)
            sign.is_fingerspelled = bool(sign.fingerspell_letters)
        else:
            sign.fingerspell_letters = []
        signs.append(sign)

    if english_input:
        _apply_question_markers(signs, english_input)
    return SentenceDescriptionSchema(signs=signs, note=generated.note)


class ASLPipeline:
    """
    ASL translation pipeline: one Gemini call per phrase (see the module docstring).
    """

    def __init__(
        self, default_api_key: Optional[str] = None, model_name: str = MODEL_NAME,
        time_budget_s: Optional[float] = None, fallback_models: tuple[str, ...] | list[str] = FALLBACK_MODELS,
    ) -> None:
        # The server key; a request's own key (custom) gets a short-lived client.
        # Callers pass it explicitly (app.py reads it from Settings, which loads .env);
        # the env var is a fallback for the CLI and tests.
        self._init_api_key: Optional[str] = default_api_key or os.environ.get("GOOGLE_API_KEY")
        # The main model first, then fallbacks, each once
        self._models: tuple[str, ...] = tuple(dict.fromkeys([model_name, *fallback_models]))
        # Per-request budget (the route's TRANSLATE_TIMEOUT_SECONDS): no Gemini call or retry past it
        self._time_budget_s = time_budget_s
        self._server_client = None  # created lazily, reused across requests, closed in close()
        self._client_lock = threading.Lock()
        self._stats_lock = threading.Lock()
        self._stats = _PipelineStats()

    def _get_server_client(self):
        with self._client_lock:
            if self._server_client is None:
                self._server_client = _make_client(self._init_api_key)
            return self._server_client

    @contextmanager
    def _client_for(self, api_key: Optional[str]) -> Iterator:
        """Shared client for the server key; a short-lived, closed client for custom keys."""
        if not api_key or api_key == self._init_api_key:
            yield self._get_server_client()
            return
        client = _make_client(api_key)
        try:
            yield client
        finally:
            _close_client(client)

    def close(self) -> None:
        """Close the shared server client (shutdown)."""
        with self._client_lock:
            if self._server_client is not None:
                _close_client(self._server_client)
                self._server_client = None

    def invoke(self, state: dict, api_key: Optional[str] = None) -> dict:
        """Translate state["english_input"]. Pass api_key to use a caller's own key."""
        english_input = state["english_input"]
        api_key = api_key or self._init_api_key
        deadline = time.monotonic() + self._time_budget_s if self._time_budget_s else None
        with self._client_for(api_key) as client:
            return self._invoke(english_input, client, deadline)

    def _invoke(self, english_input: str, client, deadline: Optional[float] = None) -> dict:
        try:
            gloss, result, usage, model, corrected = _run_translation(
                english_input, client=client, models=self._models, deadline=deadline
            )
        except Exception as e:
            print(f"{Fore.RED}Translation error: {e}{Style.RESET_ALL}")
            return {"english_input": english_input, "error": str(e)}

        c = _usage_counts(usage)
        with self._stats_lock:  # up to MAX_CONCURRENT_TRANSLATIONS threads add here
            self._stats.requests += 1
            self._stats.fallback_answers += model != self._models[0]
            self._stats.corrective_retries += corrected
            self._stats.total_prompt_tokens += c["prompt"]
            self._stats.total_cached_tokens += c["cached"]
            self._stats.total_thinking_tokens += c["thinking"]
            self._stats.total_output_tokens += c["output"]
        print(f"{Fore.BLUE}   [request] {c['total']} tokens total ({model}){Style.RESET_ALL}")

        english_words = [_gloss_key(w) for w in english_input.split()]
        plan = GrammarPlanSchema(
            should_reorder=[_gloss_key(g) for g in gloss.split()] != english_words,
            asl_gloss_order=gloss,
        )
        return {
            "english_input": english_input,
            "grammar_plan": plan,
            "translated_input": gloss,
            "final_output": result,
            "model": model,
        }

    def get_stats(self) -> dict:
        """Lifetime request and token counts for this pipeline instance."""
        with self._stats_lock:  # one consistent snapshot
            s = _PipelineStats(**vars(self._stats))
        return {
            "requests": s.requests,
            "models": list(self._models),
            "fallback_answers": s.fallback_answers,
            "corrective_retries": s.corrective_retries,
            "tokens": {
                "prompt": s.total_prompt_tokens,
                "prompt_cached": s.total_cached_tokens,
                "thinking": s.total_thinking_tokens,
                "output": s.total_output_tokens,
            },
        }


def build_asl_graph(
    default_api_key: Optional[str] = None, model_name: str = MODEL_NAME, time_budget_s: Optional[float] = None,
    fallback_models: tuple[str, ...] | list[str] = FALLBACK_MODELS,
) -> ASLPipeline:
    """Return a new ASLPipeline instance."""
    return ASLPipeline(default_api_key, model_name, time_budget_s, fallback_models)
