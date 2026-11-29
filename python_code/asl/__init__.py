"""
ASL Translation Package

One-call pipeline that converts English sentences into the ASL gloss order and
detailed sign descriptions, grounded by the verified knowledge base, with model
fallback. Uses the Google Gemini API directly via google-genai.

Modules:
  schemas        — Pydantic models and ASL state TypedDict
  knowledge_base — Verified sign KB loading + exact/semantic lookup
  pipeline       — ASLPipeline class and build_asl_graph() factory
  cli            — Interactive CLI for local testing
"""

from .pipeline import build_asl_graph
from .schemas import (
    SentenceDescriptionSchema,
    DescriptionSchema,
    GrammarPlanSchema,
    ASLState,
)

__all__ = [
    "build_asl_graph",
    "SentenceDescriptionSchema",
    "DescriptionSchema",
    "GrammarPlanSchema",
    "ASLState",
]
