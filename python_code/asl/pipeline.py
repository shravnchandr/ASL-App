"""
Google-genai pipeline for ASL translation.

Uses google-genai directly (no LangChain/LangGraph) to keep memory footprint
low on small hosts (512MB RAM).

Two-agent pipeline:
  1. Grammar Agent  — applies 11 ASL grammar rules, outputs gloss sequence
  2. Translation Agent — generates detailed sign descriptions grounded by the KB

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
)
from .knowledge_base import (
    _build_knowledge_context,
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


MODEL_NAME = "gemini-2.5-flash"  # default; ASLPipeline(model_name=...) overrides (Settings.model_name)

# After a failed cache creation, wait this long before trying again
_GRAMMAR_CACHE_RETRY_S = 600

# Per-HTTP-call deadline. _gemini_with_retry may retry, so total worst case is
# bounded by attempts × this + backoff; the route also enforces its own budget.
_HTTP_TIMEOUT_MS = 25_000


@dataclass
class _PipelineStats:
    """Cumulative token and cache metrics for the lifetime of this pipeline instance."""

    requests: int = 0
    grammar_cache_hits: int = 0
    grammar_cache_misses: int = 0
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


def _is_stale_cache_error(e: Exception) -> bool:
    """The grammar cache expired or was evicted. Only errors that are about the
    cache count: a bare INVALID_ARGUMENT (bad request, bad key) does not."""
    msg = str(e).lower()
    return "cache" in msg and any(
        k in msg for k in ("not found", "not_found", "expired", "permission denied", "invalid")
    )


def _gemini_with_retry(fn, *args, _deadline: Optional[float] = None, **kwargs):
    """Call fn(*args, **kwargs), retrying transient Gemini errors.

    _deadline (time.monotonic()) is the request's time budget: no call starts
    after it and no retry waits past it. The route stops waiting at its own
    timeout, but this thread runs on, so without it an abandoned request could
    keep a worker slot busy for minutes of retries."""
    for attempt in range(_MAX_RETRIES):
        if _deadline is not None and time.monotonic() >= _deadline:
            raise TimeoutError("translation time budget used up")
        try:
            return fn(*args, **kwargs)
        except Exception as e:
            if not _is_transient(e) or attempt == _MAX_RETRIES - 1:
                raise
            # Full jitter, so simultaneous failures don't retry in lockstep
            delay = _RETRY_BASE_DELAY * (2 ** attempt) * random.uniform(0.5, 1.0)
            if _deadline is not None and time.monotonic() + delay >= _deadline:
                raise
            print(
                f"{Fore.YELLOW}  Gemini transient error (attempt {attempt + 1}/{_MAX_RETRIES}), "
                f"retrying in {delay:.0f}s: {e}{Style.RESET_ALL}"
            )
            time.sleep(delay)


_GRAMMAR_SYSTEM_PROMPT = (
    "You are an expert ASL linguist and grammarian trained in the grammar of American Sign Language "
    "as described by Valli, Lucas, and Ceil (Linguistics of American Sign Language) and Bill Vicars (Lifeprint/ASLU).\n\n"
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
    "Example: 'How are you? Nice weather outside today' → 'YOU HOW WEATHER OUTSIDE TODAY NICE'\n"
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


def _run_instructor_agent(
    input_text: str,
    original_input: str,
    api_key: Optional[str] = None,
    *,
    client=None,
    model: str = MODEL_NAME,
    deadline: Optional[float] = None,
) -> tuple[SentenceDescriptionSchema, Optional[GenerateContentResponseUsageMetadata]]:
    """Call the Translation Agent and return a SentenceDescriptionSchema."""
    print(
        f"{Fore.MAGENTA}🤖 Instructor Agent: Generating signs for {len(input_text.split())} glosses...{Style.RESET_ALL}"
    )

    knowledge_context = _build_knowledge_context(input_text)
    if knowledge_context:
        print(
            f"{Fore.CYAN}   -> Knowledge base: injecting verified descriptions{Style.RESET_ALL}"
        )

    system_prompt = (
        "You are an expert ASL lexicographer and teacher. Generate detailed sign descriptions "
        "for each gloss in the ASL gloss sequence.\n\n"
        + (knowledge_context + "\n\n" if knowledge_context else "")
        + "## CRITICAL: CONTEXT-AWARE SIGN DESCRIPTIONS\n"
        "Every gloss you receive represents an ASL **sign** (a word or concept), NOT an alphabet "
        "letter. Alphabet letters only appear with an fs- prefix (fingerspelling). A bare gloss "
        "like I, A, or any single character is a WORD used in sentence context — describe the "
        "ASL sign for that word's meaning, not the alphabet handshape.\n\n"
        "Common examples:\n"
        "- I (pronoun) = index finger points at own chest; NOT the I-handshape (pinky up)\n"
        "- A (rare in ASL glosses, but if present) = context-dependent word sign; NOT the A-handshape (closed fist)\n\n"
        "Always interpret each gloss based on the original English sentence and its meaning in context.\n\n"
        "For each sign in the ASL gloss sequence, provide:\n"
        "1. word: The ASL gloss (use the capitalized gloss exactly as given)\n"
        "2. simple_description: A 1-2 sentence plain English guide written for a complete beginner. "
        "NO technical ASL jargon or handshape letter codes (not 'O handshape' — say 'cup your fingers'). "
        "Write it like a friend showing you the sign in person. Generate this for EVERY sign, "
        "including KB-verified ones — synthesize it from the sign's movement and hand position.\n"
        "3. hand_shape: Detailed hand configuration (e.g., 'flat B handshape, fingers together')\n"
        "4. location: Body location where the sign is performed\n"
        "5. movement: Precise motion description\n"
        "6. non_manual_markers: Facial expressions, head movement, body posture\n\n"
        "IMPORTANT: For signs listed in VERIFIED SIGN DESCRIPTIONS above, copy those descriptions "
        "faithfully. For signs listed under FINGERSPELLING REQUIRED above, copy those values exactly "
        "(is_fingerspelled=true, fingerspell_letters as listed, use the clean name as the word). "
        "Only generate new descriptions for signs marked under 'Signs to generate'.\n\n"
        "For the 'note' field, explain the ASL grammar transformation:\n"
        "- What English words were omitted and why (articles, linking verbs, etc.)\n"
        "- How word order changed (TTC structure, negation, wh-question placement)\n"
        "- Facial expression requirements for the sentence type\n"
        "- Any directional or spatial grammar in use\n"
        "- Tips for natural, fluent signing\n\n"
        f"Original English: '{original_input}'\n"
        f"ASL Gloss Order: '{input_text}'"
    )

    def generate(contents: str):
        response = _gemini_with_retry(
            client.models.generate_content,
            _deadline=deadline,
            model=model,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                temperature=0.0,
                response_mime_type="application/json",
                response_schema=GeneratedSentenceSchema,
            ),
        )
        _log_usage("translation", response.usage_metadata)
        parsed = GeneratedSentenceSchema.model_validate_json(_response_json(response, "Translation agent"))
        return parsed, response.usage_metadata

    owns_client = client is None
    if owns_client:
        client = _make_client(api_key)
    try:
        generated, first_usage = generate("Generate detailed ASL sign descriptions for the gloss sequence.")
        usage = first_usage
        signs, missing = _align_signs(generated.signs, input_text)
        if missing:
            # One corrective attempt; a second incomplete answer fails the request
            # so it is never returned or cached as a successful translation.
            print(
                f"{Fore.YELLOW}   -> {len(missing)} gloss(es) without a sign; asking again{Style.RESET_ALL}"
            )
            generated, retry_usage = generate(
                "Your previous answer did not cover the gloss sequence. Return exactly one sign "
                "per gloss, in this order, using each gloss as the word: "
                + " | ".join(input_text.split())
            )
            signs, missing = _align_signs(generated.signs, input_text)
            usage = _merge_usage(first_usage, retry_usage)  # both calls are billed
    finally:
        if owns_client:
            _close_client(client)
    if missing:
        raise ValueError(
            f"Translation agent left out {len(missing)} of {len(input_text.split())} glosses"
        )
    return _postprocess_signs(generated, signs), usage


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


def _postprocess_signs(
    generated: GeneratedSentenceSchema, aligned: list[tuple[str, object]]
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

    return SentenceDescriptionSchema(signs=signs, note=generated.note)


class ASLPipeline:
    """
    Two-agent ASL translation pipeline (Grammar Agent → Translation Agent).
    """

    def __init__(
        self, default_api_key: Optional[str] = None, model_name: str = MODEL_NAME,
        time_budget_s: Optional[float] = None, use_grammar_cache: bool = False,
    ) -> None:
        # Store the startup API key so cache is skipped for custom user keys (different key).
        # Callers pass it explicitly (app.py reads it from Settings, which loads .env);
        # the env var is a fallback for the CLI and tests.
        self._init_api_key: Optional[str] = default_api_key or os.environ.get("GOOGLE_API_KEY")
        self._model = model_name
        # Per-request budget (the route's TRANSLATE_TIMEOUT_SECONDS): no Gemini call or retry past it
        self._time_budget_s = time_budget_s
        self._server_client = None  # created lazily, reused across requests, closed in close()
        self._client_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        # When creating the cache failed, the next attempt is due at this time
        # (time.monotonic()); without it one failure meant no cache until a restart
        self._grammar_cache_retry_at: Optional[float] = None
        # Off by default (ENABLE_GRAMMAR_CACHE): the prompt is ~1.4k tokens, Gemini 2.5
        # already discounts repeated prefixes implicitly, and an explicit cache is
        # billed per hour it exists, so at low traffic it costs more than it saves
        # (and free-tier keys may not be allowed to create one at all)
        self._grammar_cache_name: Optional[str] = (
            self._create_grammar_cache_or_schedule() if use_grammar_cache and self._init_api_key else None
        )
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
        """Delete this process's grammar cache (it is billed until it expires), then
        close the shared client. Blocking: call it from a worker thread."""
        with self._cache_lock:
            name, self._grammar_cache_name = self._grammar_cache_name, None
            self._grammar_cache_retry_at = None
        if name:
            try:
                self._get_server_client().caches.delete(name=name)
            except Exception as e:
                print(f"{Fore.YELLOW}  Could not delete grammar cache {name}: {e}{Style.RESET_ALL}")
        with self._client_lock:
            if self._server_client is not None:
                _close_client(self._server_client)
                self._server_client = None

    def _try_create_grammar_cache(self) -> Optional[str]:
        """Upload _GRAMMAR_SYSTEM_PROMPT to Gemini's cache. Returns the cache name or None."""
        try:
            client = self._get_server_client()
            cache = client.caches.create(
                model=self._model,
                config=types.CreateCachedContentConfig(
                    system_instruction=_GRAMMAR_SYSTEM_PROMPT,
                    ttl="86400s",  # 24 hours — covers a full deployment cycle
                ),
            )
            print(
                f"{Fore.GREEN}✓ Grammar context cache created: {cache.name}{Style.RESET_ALL}"
            )
            return cache.name
        except Exception as e:
            print(
                f"{Fore.YELLOW}  Grammar cache skipped ({e}); using inline prompt.{Style.RESET_ALL}"
            )
            return None

    def _create_grammar_cache_or_schedule(self) -> Optional[str]:
        """Create the cache; on failure, schedule another attempt after a cooldown."""
        name = self._try_create_grammar_cache()
        self._grammar_cache_retry_at = None if name else time.monotonic() + _GRAMMAR_CACHE_RETRY_S
        return name

    def _uses_server_key(self, api_key: Optional[str]) -> bool:
        return bool(self._init_api_key) and (api_key or self._init_api_key) == self._init_api_key

    def _can_use_grammar_cache(self, api_key: Optional[str] = None) -> bool:
        """True only when the server's own key is being used (cache was built with it)."""
        return self._grammar_cache_name is not None and self._uses_server_key(api_key)

    def _retry_grammar_cache_if_due(self) -> None:
        """No cache because creating it failed: try again once the cooldown is over."""
        retry_at = self._grammar_cache_retry_at
        if self._grammar_cache_name is not None or retry_at is None or time.monotonic() < retry_at:
            return
        with self._cache_lock:
            if self._grammar_cache_name is None and self._grammar_cache_retry_at == retry_at:
                self._grammar_cache_name = self._create_grammar_cache_or_schedule()

    def _refresh_grammar_cache(self, stale_name: str) -> Optional[str]:
        """Recreate an expired cache once; concurrent callers reuse the replacement."""
        with self._cache_lock:
            if self._grammar_cache_name == stale_name:
                print(f"{Fore.YELLOW}  Grammar cache stale, recreating...{Style.RESET_ALL}")
                self._grammar_cache_name = self._create_grammar_cache_or_schedule()
            return self._grammar_cache_name

    def _run_grammar_agent(
        self, english_input: str, api_key: Optional[str] = None, client=None, deadline: Optional[float] = None
    ) -> tuple[GrammarPlanSchema, Optional[GenerateContentResponseUsageMetadata]]:
        """Call the Grammar Agent. Uses context cache when the server key is active."""
        print(f"{Fore.MAGENTA}🧠 Grammar Agent: Planning ASL structure...{Style.RESET_ALL}")
        if client is None:
            with self._client_for(api_key) as owned:
                return self._run_grammar_agent(english_input, api_key, owned, deadline)
        if self._uses_server_key(api_key):
            self._retry_grammar_cache_if_due()
        cache_name = self._grammar_cache_name if self._can_use_grammar_cache(api_key) else None

        def _make_config(cache_name: Optional[str]) -> types.GenerateContentConfig:
            if cache_name:
                return types.GenerateContentConfig(
                    cached_content=cache_name,
                    temperature=0.0,
                    response_mime_type="application/json",
                    response_schema=GrammarPlanSchema,
                )
            return types.GenerateContentConfig(
                system_instruction=_GRAMMAR_SYSTEM_PROMPT,
                temperature=0.0,
                response_mime_type="application/json",
                response_schema=GrammarPlanSchema,
            )

        contents = (
            f"Analyze this English input for ASL grammar "
            f"(may contain multiple sentences — translate all of them): '{english_input}'"
        )

        try:
            response = _gemini_with_retry(
                client.models.generate_content,
                _deadline=deadline,
                model=self._model, contents=contents, config=_make_config(cache_name)
            )
        except Exception as e:
            # Cache expired or was evicted — attempt recreation, then retry with the
            # *new* cache name (or the inline prompt if recreation failed).
            if cache_name and _is_stale_cache_error(e):
                new_cache_name = self._refresh_grammar_cache(cache_name)
                response = _gemini_with_retry(
                    client.models.generate_content,
                    _deadline=deadline,
                    model=self._model,
                    contents=contents,
                    config=_make_config(new_cache_name),
                )
            else:
                raise

        usage = response.usage_metadata
        _log_usage("grammar", usage)
        plan = GrammarPlanSchema.model_validate_json(_response_json(response, "Grammar agent"))
        print(f"{Fore.GREEN}   -> Reorder needed: {plan.should_reorder}{Style.RESET_ALL}")
        return plan, usage

    def invoke(self, state: dict, api_key: Optional[str] = None) -> dict:
        """Run Grammar Agent → Translation Agent. Pass api_key to override the env-var key."""
        english_input = state["english_input"]
        api_key = api_key or self._init_api_key
        deadline = time.monotonic() + self._time_budget_s if self._time_budget_s else None
        with self._client_for(api_key) as client:
            return self._invoke(english_input, api_key, client, deadline)

    def _invoke(self, english_input: str, api_key: Optional[str], client, deadline: Optional[float] = None) -> dict:
        try:
            plan, grammar_usage = self._run_grammar_agent(english_input, api_key, client, deadline)
        except Exception as e:
            print(f"{Fore.RED}Grammar Agent Error: {e}{Style.RESET_ALL}")
            return {"english_input": english_input, "error": str(e)}

        # A blank gloss order (only spaces) is no plan: fall back to the English
        input_text = plan.asl_gloss_order.strip() or english_input
        if plan.should_reorder:
            print(
                f"{Fore.CYAN}✨ Reorder Node: Using ASL order ({len(input_text.split())} glosses){Style.RESET_ALL}"
            )

        try:
            result, translation_usage = _run_instructor_agent(
                input_text, english_input, api_key, client=client, model=self._model, deadline=deadline
            )
        except Exception as e:
            print(f"{Fore.RED}Instructor Agent Error: {e}{Style.RESET_ALL}")
            return {
                "english_input": english_input,
                "grammar_plan": plan,
                "error": str(e),
            }

        gc = _usage_counts(grammar_usage)
        tc = _usage_counts(translation_usage)
        with self._stats_lock:  # up to MAX_CONCURRENT_TRANSLATIONS threads add here
            self._stats.requests += 1
            self._stats.total_prompt_tokens += gc["prompt"] + tc["prompt"]
            self._stats.total_cached_tokens += gc["cached"] + tc["cached"]
            self._stats.total_thinking_tokens += gc["thinking"] + tc["thinking"]
            self._stats.total_output_tokens += gc["output"] + tc["output"]
            if gc["cached"] > 0:
                self._stats.grammar_cache_hits += 1
            else:
                self._stats.grammar_cache_misses += 1
        req_total = gc["total"] + tc["total"]
        print(
            f"{Fore.BLUE}   [request] {req_total} tokens total  "
            f"(grammar={gc['total']}  translation={tc['total']}){Style.RESET_ALL}"
        )

        return {
            "english_input": english_input,
            "grammar_plan": plan,
            "translated_input": input_text,
            "final_output": result,
        }


    def get_stats(self) -> dict:
        """Return lifetime token usage and cache metrics for this pipeline instance."""
        with self._stats_lock:  # one consistent snapshot
            s = _PipelineStats(**vars(self._stats))
        hit_rate = (
            s.grammar_cache_hits / s.requests * 100 if s.requests else 0.0
        )
        full_rate_prompt = s.total_prompt_tokens - s.total_cached_tokens  # cached subset is already discounted
        return {
            "requests": s.requests,
            "grammar_cache": {
                "hits": s.grammar_cache_hits,
                "misses": s.grammar_cache_misses,
                "hit_rate": f"{hit_rate:.0f}%",
            },
            "tokens": {
                "prompt_full_rate": full_rate_prompt,
                "prompt_cached_rate": s.total_cached_tokens,
                "thinking": s.total_thinking_tokens,
                "output": s.total_output_tokens,
            },
        }


def build_asl_graph(
    default_api_key: Optional[str] = None, model_name: str = MODEL_NAME, time_budget_s: Optional[float] = None,
    use_grammar_cache: bool = False,
) -> ASLPipeline:
    """Return a new ASLPipeline instance."""
    return ASLPipeline(default_api_key, model_name, time_budget_s, use_grammar_cache)
