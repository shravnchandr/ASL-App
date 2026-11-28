"""
Deterministic pipeline tests using a fake Gemini client (no network calls).

Covers server-side verification provenance, KB field grounding, fingerspelling,
gloss pairing, retries and the time budget, and grammar cache upkeep.
"""

import json
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors as genai_errors

from python_code.asl import pipeline
from python_code.asl.knowledge_base import (
    SIGN_KNOWLEDGE_BASE,
    _extract_fs_glosses,
    _get_kb_exact_entries,
)
from python_code.asl.schemas import GeneratedSentenceSchema


def _sign(word: str, **overrides) -> dict:
    base = {
        "word": word,
        "simple_description": f"Model-written guide for {word}",
        "hand_shape": "model hand shape",
        "location": "model location",
        "movement": "model movement",
        "non_manual_markers": "model nmm",
        "is_fingerspelled": False,
        "fingerspell_letters": [],
    }
    base.update(overrides)
    return base


class FakeClient:
    """Returns queued JSON payloads from models.generate_content and records configs."""

    def __init__(self, payloads: list[dict]):
        self._payloads = list(payloads)
        self.configs: list = []
        self.models = SimpleNamespace(generate_content=self._generate)

    def _generate(self, *, model, contents, config):
        self.configs.append(config)
        payload = self._payloads.pop(0)
        return SimpleNamespace(text=json.dumps(payload), usage_metadata=None)


@pytest.fixture
def fake_gemini(monkeypatch):
    def install(*payloads: dict) -> FakeClient:
        client = FakeClient(list(payloads))
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        return client

    return install


def _translate(fake_gemini, gloss: str, signs: list[dict]):
    fake_gemini({"signs": signs, "note": "n"})
    result, _ = pipeline._run_instructor_agent(gloss, "original", api_key="k")
    return result


class TestVerificationProvenance:
    def test_model_cannot_mark_unknown_sign_verified(self, fake_gemini):
        result = _translate(
            fake_gemini,
            "UNKNOWN_AUDIT_SIGN",
            [_sign("UNKNOWN_AUDIT_SIGN", kb_verified=True)],
        )
        assert result.signs[0].kb_verified is False

    def test_response_schema_has_no_provenance_field(self, fake_gemini):
        client = fake_gemini({"signs": [_sign("HELLO")], "note": "n"})
        pipeline._run_instructor_agent("HELLO", "hello", api_key="k")
        schema = client.configs[0].response_schema
        assert schema is GeneratedSentenceSchema
        sign_fields = schema.model_fields["signs"].annotation.__args__[0].model_fields
        assert "kb_verified" not in sign_fields

    def test_exact_match_uses_kb_fields_not_model_fields(self, fake_gemini):
        result = _translate(fake_gemini, "HELLO", [_sign("HELLO")])
        sign = result.signs[0]
        entry = SIGN_KNOWLEDGE_BASE["hello"]
        assert sign.kb_verified is True
        for field in ("hand_shape", "location", "movement", "non_manual_markers"):
            assert getattr(sign, field) == entry[field]
        # beginner paraphrase remains model-written
        assert sign.simple_description == "Model-written guide for HELLO"

    @pytest.mark.parametrize("word", ["THANK-YOU", "Thank you", "thank_you"])
    def test_hyphenated_compound_matches(self, fake_gemini, word):
        result = _translate(fake_gemini, "THANK-YOU", [_sign(word)])
        assert result.signs[0].kb_verified is True
        assert result.signs[0].movement == SIGN_KNOWLEDGE_BASE["thank_you"]["movement"]

    def test_bare_letter_gloss_is_not_verified(self, fake_gemini):
        # "I" is the pronoun, not the alphabet letter entry
        result = _translate(fake_gemini, "I", [_sign("I")])
        assert result.signs[0].kb_verified is False
        assert result.signs[0].hand_shape == "model hand shape"

    def test_semantic_matches_are_not_verified(self, monkeypatch):
        from python_code.asl import knowledge_base

        monkeypatch.setattr(
            knowledge_base,
            "_semantic_lookup",
            lambda g: ("happy", SIGN_KNOWLEDGE_BASE["happy"], 0.9),
        )
        assert _get_kb_exact_entries("GLAD") == {}

    def test_semantic_matches_are_hints_not_verified_descriptions(self, monkeypatch):
        from python_code.asl import knowledge_base

        monkeypatch.setattr(
            knowledge_base,
            "_semantic_lookup",
            lambda g: ("mother", SIGN_KNOWLEDGE_BASE["mother"], 0.62) if g == "FATHER-IN-LAW" else None,
        )
        context = knowledge_base._build_knowledge_context("HELLO FATHER-IN-LAW")
        verified, _, hints = context.partition("## POSSIBLY RELATED SIGNS")
        assert "### HELLO" in verified and "FATHER-IN-LAW" not in verified
        assert "### FATHER-IN-LAW (closest library sign: mother" in hints

    def test_fingerspelling_section_without_a_knowledge_base(self, monkeypatch):
        from python_code.asl import knowledge_base

        monkeypatch.setattr(knowledge_base, "SIGN_KNOWLEDGE_BASE", {})
        assert "## FINGERSPELLING REQUIRED" in knowledge_base._build_knowledge_context("fs-SARAH")


class TestOutputConsistency:
    def test_empty_sign_list_is_an_error(self, fake_gemini):
        fake_gemini({"signs": [], "note": "n"}, {"signs": [], "note": "n"})
        with pytest.raises(ValueError):
            pipeline._run_instructor_agent("HELLO", "hello", api_key="k")

    def test_empty_output_is_reported_not_returned(self, fake_gemini, monkeypatch):
        monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
        fake_gemini(
            {"should_reorder": False, "asl_gloss_order": "HELLO"},
            {"signs": [], "note": "n"},
            {"signs": [], "note": "n"},
        )
        out = pipeline.ASLPipeline(default_api_key=None).invoke({"english_input": "hello"}, api_key="k")
        assert out.get("error") and "final_output" not in out

    def test_verified_sign_is_never_fingerspelled(self, fake_gemini):
        result = _translate(
            fake_gemini, "HELLO", [_sign("HELLO", is_fingerspelled=True, fingerspell_letters=["X"])]
        )
        sign = result.signs[0]
        assert sign.kb_verified is True
        assert sign.is_fingerspelled is False and sign.fingerspell_letters == []

    def test_model_identified_name_is_spelled_from_its_word(self, fake_gemini):
        result = _translate(
            fake_gemini, "ZORBLAX", [_sign("ZORBLAX", is_fingerspelled=True, fingerspell_letters=["X"])]
        )
        assert result.signs[0].is_fingerspelled is True
        assert result.signs[0].fingerspell_letters == list("ZORBLAX")

    def test_letters_without_the_flag_are_dropped(self, fake_gemini):
        result = _translate(fake_gemini, "ZORBLAX", [_sign("ZORBLAX", fingerspell_letters=["Z"])])
        assert result.signs[0].is_fingerspelled is False
        assert result.signs[0].fingerspell_letters == []


class TestGlossCoverage:
    def _words(self, result):
        return [s.word for s in result.signs]

    def test_reversed_signs_are_put_in_gloss_order(self, fake_gemini):
        result = _translate(fake_gemini, "HELLO WATER", [_sign("WATER"), _sign("HELLO")])
        assert self._words(result) == ["HELLO", "WATER"]

    def test_signs_outside_the_gloss_are_dropped(self, fake_gemini):
        result = _translate(
            fake_gemini, "HELLO WATER", [_sign("HELLO"), _sign("BANANA"), _sign("WATER")]
        )
        assert self._words(result) == ["HELLO", "WATER"]

    def test_repeated_gloss_reuses_its_sign(self, fake_gemini):
        result = _translate(fake_gemini, "YOU HELP YOU", [_sign("YOU"), _sign("HELP")])
        assert self._words(result) == ["YOU", "HELP", "YOU"]
        assert result.signs[0] is not result.signs[2]

    def test_missing_gloss_is_asked_for_again(self, fake_gemini):
        client = fake_gemini(
            {"signs": [_sign("HELLO")], "note": "n"},
            {"signs": [_sign("HELLO"), _sign("WATER")], "note": "second"},
        )
        result, _ = pipeline._run_instructor_agent("HELLO WATER", "hello water", api_key="k")
        assert self._words(result) == ["HELLO", "WATER"] and result.note == "second"
        assert len(client.configs) == 2

    @pytest.mark.parametrize("signs", [[_sign("HELLO")], [_sign("BANANA"), _sign("APPLE")]])
    def test_incomplete_output_is_rejected_after_one_retry(self, fake_gemini, signs):
        client = fake_gemini({"signs": signs, "note": "n"}, {"signs": signs, "note": "n"})
        with pytest.raises(ValueError):
            pipeline._run_instructor_agent("HELLO WATER", "hello water", api_key="k")
        assert len(client.configs) == 2

    def test_digit_gloss_uses_the_verified_number_sign(self, fake_gemini):
        result = _translate(fake_gemini, "3 BOOK", [_sign("3"), _sign("BOOK")])
        assert result.signs[0].kb_verified is True
        assert result.signs[0].movement == SIGN_KNOWLEDGE_BASE["three"]["movement"]


class TestNumericFingerspelling:
    def test_extract_keeps_digits(self):
        fs = _extract_fs_glosses("YOU CALL-ME fs-6-1-7 fs-5-5-5 fs-1-2-3-4")
        assert fs == {
            "6-1-7": ["6", "1", "7"],
            "5-5-5": ["5", "5", "5"],
            "1-2-3-4": ["1", "2", "3", "4"],
        }

    def test_extract_letters_unchanged(self):
        fs = _extract_fs_glosses("fs-NEW-YORK-CITY fs-SARAH")
        assert fs["NEW-YORK-CITY"] == list("NEWYORKCITY")
        assert fs["SARAH"] == list("SARAH")

    def test_phone_number_postprocessing(self, fake_gemini):
        gloss = "YOU CALL-ME fs-6-1-7 fs-5-5-5 fs-1-2-3-4"
        result = _translate(
            fake_gemini,
            gloss,
            [
                _sign("YOU"),
                _sign("CALL-ME"),
                _sign("6-1-7"),
                _sign("555"),
                _sign("fs-1-2-3-4"),
            ],
        )
        spelled = [(s.word, s.fingerspell_letters) for s in result.signs if s.is_fingerspelled]
        assert spelled == [
            ("617", ["6", "1", "7"]),
            ("555", ["5", "5", "5"]),
            ("1234", ["1", "2", "3", "4"]),
        ]
        assert all(not s.kb_verified for s in result.signs if s.is_fingerspelled)

    def test_multiword_name_display(self, fake_gemini):
        result = _translate(fake_gemini, "fs-NEW-YORK-CITY", [_sign("NEW-YORK-CITY")])
        assert result.signs[0].word == "New York City"
        assert result.signs[0].fingerspell_letters == list("NEWYORKCITY")


class TestPipelineInvoke:
    def test_invoke_end_to_end_with_fake_client(self, fake_gemini, monkeypatch):
        monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
        fake_gemini(
            {"should_reorder": False, "asl_gloss_order": "HELLO fs-SARAH"},
            {"signs": [_sign("HELLO", kb_verified=True), _sign("SARAH", kb_verified=True)], "note": "n"},
        )
        graph = pipeline.ASLPipeline(default_api_key=None)
        out = graph.invoke({"english_input": "hello sarah"}, api_key="user-key")
        signs = out["final_output"].signs
        assert [s.kb_verified for s in signs] == [True, False]
        assert signs[1].is_fingerspelled and signs[1].fingerspell_letters == list("SARAH")


class TestGrammarCacheRecovery:
    def _pipeline(self, monkeypatch, client):
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        created = []

        def fake_create(self):
            created.append("cachedContents/new")
            return "cachedContents/new"

        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", fake_create)
        graph = pipeline.ASLPipeline(default_api_key="server-key", model_name="test-model", use_grammar_cache=True)
        created.clear()
        graph._grammar_cache_name = "cachedContents/old"
        return graph, created

    def test_retry_uses_recreated_cache(self, monkeypatch):
        client = FakeClient([{"should_reorder": False, "asl_gloss_order": "HELLO"}])
        original = client._generate
        calls = {"n": 0}

        def flaky(*, model, contents, config):
            calls["n"] += 1
            if calls["n"] == 1:
                client.configs.append(config)
                raise RuntimeError("404 NOT_FOUND: cachedContents/old not found")
            return original(model=model, contents=contents, config=config)

        client.models.generate_content = flaky
        graph, created = self._pipeline(monkeypatch, client)

        graph._run_grammar_agent("hello", "server-key")
        assert [c.cached_content for c in client.configs] == ["cachedContents/old", "cachedContents/new"]
        assert created == ["cachedContents/new"]
        assert graph._grammar_cache_name == "cachedContents/new"

    def test_concurrent_stale_callers_recreate_once(self, monkeypatch):
        graph, created = self._pipeline(monkeypatch, FakeClient([]))
        assert graph._refresh_grammar_cache("cachedContents/old") == "cachedContents/new"
        # A second request that also saw the old name reuses the replacement
        assert graph._refresh_grammar_cache("cachedContents/old") == "cachedContents/new"
        assert created == ["cachedContents/new"]


class TestClientLifecycle:
    def test_custom_key_client_is_closed_and_server_client_reused(self, monkeypatch):
        made = []

        def make(api_key=None):
            c = FakeClient([
                {"should_reorder": False, "asl_gloss_order": "HELLO"},
                {"signs": [_sign("HELLO")], "note": "n"},
            ])
            c.api_key = api_key
            c.closed = False
            c.close = lambda: setattr(c, "closed", True)
            made.append(c)
            return c

        monkeypatch.setattr(pipeline, "_make_client", make)
        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", lambda self: None)
        graph = pipeline.ASLPipeline(default_api_key="server-key", model_name="m", use_grammar_cache=True)

        graph.invoke({"english_input": "hello"}, api_key="user-key")
        user_client = next(c for c in made if c.api_key == "user-key")
        assert user_client.closed

        graph.invoke({"english_input": "hello"})
        server_clients = [c for c in made if c.api_key == "server-key"]
        assert len(server_clients) == 1 and not server_clients[0].closed
        graph.close()
        assert server_clients[0].closed


class TestGlossPairing:
    """Post-processing decides from the gloss each sign was aligned to, not the model's word."""

    def test_month_and_spelled_word_stay_apart(self, fake_gemini):
        result = _translate(fake_gemini, "MAY fs-MAY", [_sign("MAY"), _sign("MAY")])
        month, spelled = result.signs
        assert month.kb_verified is True and month.is_fingerspelled is False
        assert spelled.is_fingerspelled is True and spelled.fingerspell_letters == list("MAY")
        assert spelled.kb_verified is False

    def test_loan_sign_gloss_finds_the_kb_entry(self, fake_gemini):
        result = _translate(fake_gemini, "#YES", [_sign("YES")])
        assert result.signs[0].kb_verified is True
        assert result.signs[0].movement == SIGN_KNOWLEDGE_BASE["yes"]["movement"]

    def test_accents_are_folded_for_fingerspelling(self, fake_gemini):
        result = _translate(fake_gemini, "fs-JOSÉ", [_sign("JOSÉ")])
        assert result.signs[0].fingerspell_letters == list("JOSE")

    def test_unspellable_name_is_not_marked_fingerspelled(self, fake_gemini):
        result = _translate(fake_gemini, "fs-北京", [_sign("北京")])
        assert result.signs[0].is_fingerspelled is False
        assert result.signs[0].fingerspell_letters == []


class TestRetryAndBudget:
    @pytest.fixture(autouse=True)
    def _no_waiting(self, monkeypatch):
        monkeypatch.setattr(pipeline.time, "sleep", lambda s: None)

    @staticmethod
    def _failing(*errors):
        """A Gemini call that raises the given errors in turn, then succeeds."""
        queue = list(errors)
        calls = []

        def call():
            calls.append(1)
            if queue:
                raise queue.pop(0)
            return "ok"
        return call, calls

    @pytest.mark.parametrize("error", [
        genai_errors.ServerError(500, {"error": {"code": 500, "message": "Internal error", "status": "INTERNAL"}}),
        genai_errors.ServerError(504, {"error": {"code": 504, "message": "Deadline", "status": "DEADLINE_EXCEEDED"}}),
        genai_errors.ClientError(429, {"error": {"code": 429, "message": "Quota", "status": "RESOURCE_EXHAUSTED"}}),
        httpx.ReadTimeout("timed out"),
    ])
    def test_transient_errors_are_retried(self, error):
        call, calls = self._failing(error)
        assert pipeline._gemini_with_retry(call) == "ok"
        assert len(calls) == 2

    def test_a_bad_request_is_not_retried(self):
        bad = genai_errors.ClientError(400, {"error": {"code": 400, "message": "Bad", "status": "INVALID_ARGUMENT"}})
        call, calls = self._failing(bad)
        with pytest.raises(genai_errors.ClientError):
            pipeline._gemini_with_retry(call)
        assert len(calls) == 1

    def test_no_call_or_retry_past_the_deadline(self):
        call, calls = self._failing(httpx.ReadTimeout("timed out"))
        # Retrying would wait ~1-2 s; only 0.5 s of budget is left
        with pytest.raises(httpx.ReadTimeout):
            pipeline._gemini_with_retry(call, _deadline=pipeline.time.monotonic() + 0.5)
        assert len(calls) == 1
        with pytest.raises(TimeoutError):
            pipeline._gemini_with_retry(call, _deadline=pipeline.time.monotonic() - 1)
        assert len(calls) == 1

    def test_empty_response_is_a_clear_error(self, monkeypatch):
        blocked = SimpleNamespace(text=None, usage_metadata=None, candidates=[SimpleNamespace(finish_reason="SAFETY")])
        client = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **kw: blocked))
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        with pytest.raises(ValueError, match="no text.*SAFETY"):
            pipeline._run_instructor_agent("HELLO", "hello", api_key="k")

    def test_uppercase_json_fence_is_stripped(self):
        assert pipeline._strip_json_fences('```JSON\n{"a": 1}\n```') == '{"a": 1}'


class TestGrammarCacheUpkeep:
    def test_a_bad_request_does_not_recreate_the_cache(self):
        assert not pipeline._is_stale_cache_error(RuntimeError("400 INVALID_ARGUMENT: contents are empty"))
        assert pipeline._is_stale_cache_error(RuntimeError("403 PERMISSION_DENIED: CachedContent not found (or permission denied)"))
        assert pipeline._is_stale_cache_error(RuntimeError("400 INVALID_ARGUMENT: cached content has expired"))

    def test_failed_creation_is_retried_after_the_cooldown(self, monkeypatch):
        attempts = []

        def create(self):
            attempts.append(1)
            return None if len(attempts) == 1 else "cachedContents/later"

        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", create)
        graph = pipeline.ASLPipeline(default_api_key="server-key", model_name="m", use_grammar_cache=True)
        assert graph._grammar_cache_name is None
        graph._retry_grammar_cache_if_due()
        assert len(attempts) == 1  # still cooling down
        graph._grammar_cache_retry_at = pipeline.time.monotonic() - 1
        graph._retry_grammar_cache_if_due()
        assert graph._grammar_cache_name == "cachedContents/later"
        assert graph._grammar_cache_retry_at is None

    def test_off_by_default_never_creates_a_cache(self, monkeypatch):
        """An explicit cache is billed per hour; without opting in, none is made,
        not at startup and not by the retry path."""
        created = []
        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", lambda self: created.append(1))
        client = FakeClient([
            {"should_reorder": False, "asl_gloss_order": "HELLO"},
            {"signs": [_sign("HELLO")], "note": "n"},
        ])
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        graph = pipeline.ASLPipeline(default_api_key="server-key", model_name="m")
        graph.invoke({"english_input": "hello"})
        assert created == []
        assert client.configs[0].cached_content is None
        assert client.configs[0].system_instruction  # inline prompt

    def test_close_deletes_the_cache(self, monkeypatch):
        deleted = []
        client = SimpleNamespace(
            caches=SimpleNamespace(delete=lambda name: deleted.append(name)),
        )
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        monkeypatch.setattr(pipeline, "_close_client", lambda c: None)
        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", lambda self: "cachedContents/x")
        graph = pipeline.ASLPipeline(default_api_key="server-key", model_name="m", use_grammar_cache=True)
        graph.close()
        assert deleted == ["cachedContents/x"]
        graph.close()  # a second close doesn't delete again
        assert deleted == ["cachedContents/x"]


class TestSmallPipelineFixes:
    def test_blank_gloss_order_falls_back_to_the_english(self, monkeypatch):
        client = FakeClient([
            {"should_reorder": False, "asl_gloss_order": "   "},
            {"signs": [_sign("HELLO")], "note": "n"},
        ])
        monkeypatch.setattr(pipeline, "_make_client", lambda api_key=None: client)
        monkeypatch.setattr(pipeline.ASLPipeline, "_try_create_grammar_cache", lambda self: None)
        out = pipeline.ASLPipeline(default_api_key="k", model_name="m").invoke({"english_input": "hello"})
        assert out["translated_input"] == "hello"
        assert [s.word for s in out["final_output"].signs] == ["HELLO"]

    def test_a_corrective_retry_counts_both_calls(self):
        from google.genai.types import GenerateContentResponseUsageMetadata as Usage

        merged = pipeline._merge_usage(
            Usage(prompt_token_count=100, candidates_token_count=10, total_token_count=110),
            Usage(prompt_token_count=120, candidates_token_count=12, total_token_count=132),
        )
        assert pipeline._usage_counts(merged)["total"] == 242
        assert pipeline._usage_counts(merged)["prompt"] == 220
