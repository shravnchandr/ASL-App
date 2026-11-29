"""Sign Knowledge Base: loads verified sign descriptions, provides exact + semantic lookup."""

import json
import re
import unicodedata
import os
from pathlib import Path
from typing import Optional, Tuple

from colorama import Fore, Style, init

init(autoreset=True)

_KB_PATH = Path(__file__).parent.parent / "sign_knowledge_base.json"
try:
    with open(_KB_PATH, "r", encoding="utf-8") as f:  # not the platform default
        _raw_kb = json.load(f)
    SIGN_KNOWLEDGE_BASE: dict = {  # strip _source/_schema meta keys; keep sign entries only
        k: v for k, v in _raw_kb.items() if isinstance(v, dict) and "hand_shape" in v
    }
    print(
        f"{Fore.CYAN}Loaded sign knowledge base: {len(SIGN_KNOWLEDGE_BASE)} signs{Style.RESET_ALL}"
    )
except Exception as e:
    print(
        f"{Fore.YELLOW}Warning: Could not load sign knowledge base: {e}{Style.RESET_ALL}"
    )
    SIGN_KNOWLEDGE_BASE = {}

# Keys that represent individual alphabet letters — these should only match
# fs-prefixed glosses, never bare word glosses in a sentence context.
_ALPHABET_KEYS: frozenset[str] = frozenset(
    k for k in SIGN_KNOWLEDGE_BASE if len(k) == 1 and k.isalpha()
)

# Disabled by default — sentence-transformers + numpy exceeds a 512MB host's RAM.
# Set ENABLE_SEMANTIC_LOOKUP=true to enable (requires ~200MB extra RAM).
_EMBED_MODEL = None
_KB_KEYS: list[str] = []
_KB_EMBEDDINGS = None  # numpy array when enabled
_SIMILARITY_THRESHOLD = 0.60

if os.getenv("ENABLE_SEMANTIC_LOOKUP", "false").lower() == "true":
    try:
        from sentence_transformers import SentenceTransformer

        _EMBED_MODEL = SentenceTransformer("all-MiniLM-L6-v2")
        # No single letters: a semantic match to one is always discarded, and as
        # the top hit it would hide the real one (YOU → u instead of a word sign)
        _KB_KEYS = [k for k in SIGN_KNOWLEDGE_BASE if k not in _ALPHABET_KEYS]
        # Replace underscores with spaces so "thank_you" embeds as "thank you"
        _KB_EMBEDDINGS = _EMBED_MODEL.encode(
            [k.replace("_", " ") for k in _KB_KEYS],  # "thank_you" → "thank you" for better embedding
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        print(
            f"{Fore.CYAN}Loaded semantic index: {len(_KB_KEYS)} sign embeddings{Style.RESET_ALL}"
        )
    except Exception as e:
        print(
            f"{Fore.YELLOW}Warning: Could not build semantic index: {e}{Style.RESET_ALL}"
        )
else:
    print(
        f"{Fore.CYAN}Semantic lookup disabled (ENABLE_SEMANTIC_LOOKUP not set){Style.RESET_ALL}"
    )


def _semantic_lookup(gloss: str) -> Optional[Tuple[str, dict, float]]:
    """
    Find the closest KB entry for a gloss using cosine similarity.
    Returns (matched_key, entry, similarity) if above threshold, else None.
    Embeddings are L2-normalized at startup, so dot product == cosine similarity.
    """
    if _EMBED_MODEL is None or _KB_EMBEDDINGS is None or not _KB_KEYS:
        return None

    query = gloss.lower().replace("-", " ").replace("_", " ").lstrip("#")
    import numpy as np  # noqa: PLC0415 — only reachable when semantic lookup is enabled
    query_vec = _EMBED_MODEL.encode(
        [query], normalize_embeddings=True, show_progress_bar=False
    )
    similarities = (_KB_EMBEDDINGS @ query_vec.T).flatten()
    best_idx = int(np.argmax(similarities))
    best_score = float(similarities[best_idx])

    if best_score >= _SIMILARITY_THRESHOLD:
        matched_key = _KB_KEYS[best_idx]
        return matched_key, SIGN_KNOWLEDGE_BASE[matched_key], best_score
    return None


_DIGIT_KEYS = dict(
    zip("1 2 3 4 5 6 7 8 9 10".split(), "one two three four five six seven eight nine ten".split())
)


def _exact_kb_entry(gloss: str) -> Optional[dict]:
    """
    Exact (non-semantic) KB lookup for a bare gloss: case-insensitive, hyphenated
    compounds map to underscore keys (THANK-YOU → thank_you).

    Single-letter alphabet entries are skipped — letters only match via the fs-
    prefix path, preventing "I" (pronoun) from hitting the letter "i" entry.
    """
    if gloss.lower().startswith("fs-"):
        return None
    key = gloss.lower().replace("-", "_").lstrip("#")
    key = _DIGIT_KEYS.get(key, key)  # the model writes quantities as digits: 3 CAT
    for candidate in (key, key.replace("_", "")):
        entry = SIGN_KNOWLEDGE_BASE.get(candidate)
        if entry:
            return None if candidate in _ALPHABET_KEYS else entry
    return None


def _get_kb_exact_entries(gloss_sequence: str) -> dict[str, dict]:
    """
    Return {GLOSS_UPPER: kb_entry} for glosses with an exact KB match.
    Semantic matches are intentionally excluded: they are prompt hints, not
    verified descriptions, so they must never mark a sign as verified.
    """
    entries: dict[str, dict] = {}
    for gloss in gloss_sequence.split():
        entry = _exact_kb_entry(gloss)
        if entry:
            entries[gloss.upper()] = entry
    return entries


def _fs_characters(word: str) -> list[str]:
    """Characters to fingerspell: letters and digits, dropping separators (fs-6-1-7 → 6,1,7).
    Accents are folded first (JOSÉ → J,O,S,E); other scripts have no manual alphabet letters."""
    folded = unicodedata.normalize("NFKD", word.upper())
    return [c for c in folded if c.isascii() and c.isalnum()]


def _extract_fs_glosses(gloss_sequence: str) -> dict[str, list[str]]:
    """
    Find all fs-prefixed glosses in the sequence.
    Returns {WORD_UPPER: [chars]}, e.g. {"NEW-YORK-CITY": ["N","E","W","Y","O","R","K","C","I","T","Y"]}
    or {"6-1-7": ["6","1","7"]}. Hyphens joining multi-word tokens are dropped.
    """
    fs_map: dict[str, list[str]] = {}
    for gloss in gloss_sequence.split():
        if gloss.lower().startswith("fs-"):
            word = gloss[3:].upper()
            fs_map[word] = _fs_characters(word)
    return fs_map


# Words that never need a sign reference (function words dropped by ASL grammar)
_REFERENCE_STOPWORDS = frozenset(
    "a an the is am are was were be been being to of and or but in on at for with by from "
    "it its this that these those do does did will would shall should can could may might "
    "have has had i me my you your he him his she her we us our they them their".split()
)


def _reference_candidates(english_input: str) -> list[str]:
    """Words of the English input, and adjacent pairs joined like a compound gloss
    (thank you → THANK-YOU), in order and without repeats."""
    words = re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?|\d+", english_input)
    out: list[str] = []
    for i, word in enumerate(words):
        if i + 1 < len(words):
            out.append(f"{word}-{words[i + 1]}".upper())
        out.append(word.upper())
    return list(dict.fromkeys(out))


def _build_reference_context(english_input: str) -> str:
    """
    Verified descriptions for library signs the English input may use, for the
    single translation call (src: python_code/asl/pipeline.py). The glosses don't
    exist yet when the prompt is built, so candidates come from the English words
    and adjacent pairs (THANK-YOU); a digit finds its number sign (3 → three).

    Single letters are skipped: a bare "I" or "A" is a word, not an alphabet
    letter. Exact matches are what the server later marks verified (by the gloss,
    in _postprocess_signs); semantic matches are hints only, in their own section.
    Returns "" when nothing matched.
    """
    matched: list[tuple[str, dict]] = []
    related: list[tuple[str, dict, str, float]] = []
    seen: set[int] = set()
    covered: set[str] = set()
    for cand in _reference_candidates(english_input):
        if len(cand) == 1 and cand.isalpha():
            continue
        entry = _exact_kb_entry(cand)
        if entry and id(entry) not in seen:
            seen.add(id(entry))
            matched.append((cand, entry))
            covered.update(cand.split("-"))
    for cand in _reference_candidates(english_input):
        if "-" in cand or cand in covered or len(cand) < 3 or cand.lower() in _REFERENCE_STOPWORDS:
            continue
        result = _semantic_lookup(cand)
        if result and result[0] not in _ALPHABET_KEYS and id(result[1]) not in seen:
            matched_key, entry, score = result
            seen.add(id(entry))
            related.append((cand, entry, matched_key, score))

    lines: list[str] = []

    def describe(entry: dict) -> None:
        lines.append(f"- Hand shape: {entry['hand_shape']}")
        lines.append(f"- Location: {entry['location']}")
        lines.append(f"- Movement: {entry['movement']}")
        lines.append(f"- Non-manual markers: {entry['non_manual_markers']}")
        lines.append("")

    if matched:
        lines.append(
            "## VERIFIED SIGN DESCRIPTIONS\n"
            "If you use one of these glosses, copy its hand_shape, location, movement and "
            "non_manual_markers exactly. They are technical references: never paste them into "
            "simple_description, which is always your own plain-English rewrite.\n"
        )
        for gloss, entry in matched:
            lines.append(f"### {gloss}")
            describe(entry)
    if related:
        # Embedding similarity also pairs opposites and relatives (FATHER ~ mother,
        # NO ~ yes), so these are never presented as verified or to be copied
        lines.append(
            "## POSSIBLY RELATED SIGNS (hints only — use one only if it is the same sign; "
            "otherwise describe the gloss yourself)\n"
        )
        for word, entry, matched_key, score in related:
            lines.append(f"### {word} (closest library sign: {matched_key}, similarity={score:.2f})")
            describe(entry)
    return "\n".join(lines) if lines else ""
