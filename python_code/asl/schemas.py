"""
Pydantic schemas and LangGraph state definitions for the ASL translation workflow.
"""

from typing import TypedDict, List
from pydantic import BaseModel, Field


class GeneratedSignSchema(BaseModel):
    """Fields the model generates for each sign. Provenance (kb_verified) is deliberately
    absent: it is computed server-side so the model cannot claim verification."""

    word: str = Field(description="The English word or gloss being described.")
    simple_description: str = Field(
        description=(
            "A 1-2 sentence plain English description of how to perform the sign, "
            "written for a complete beginner. Use everyday language and avoid technical "
            "ASL handshape letter codes. Describe the hand shape with a relatable metaphor "
            "(e.g. 'cup your fingers' instead of 'O handshape'). "
            "Generate this for every sign, including KB-verified ones."
        )
    )
    hand_shape: str = Field(
        description="Description of the hand shape (e.g., 'Open 5', 'A')."
    )
    location: str = Field(description="The body location where the sign is performed.")
    movement: str = Field(description="Detailed description of the sign's movement.")
    non_manual_markers: str = Field(
        description="Facial expressions or body posture required."
    )
    is_fingerspelled: bool = Field(
        default=False,
        description="True if this word is a proper noun or abbreviation that should be fingerspelled letter by letter.",
    )
    fingerspell_letters: List[str] = Field(
        default_factory=list,
        description="Ordered list of uppercase letters or digits to fingerspell, e.g. ['S','H','R','A','V','A','N'] for the name SHRAVAN or ['6','1','7'] for 617. Only populated when is_fingerspelled is true.",
    )


class DescriptionSchema(GeneratedSignSchema):
    kb_verified: bool = Field(
        default=False,
        description="Set server-side only: True when hand_shape/location/movement/non_manual_markers were copied from an exact knowledge-base match.",
    )
    face_from_sentence: bool = Field(
        default=False,
        description="Set server-side only: True when non_manual_markers were rewritten for the sentence's facial grammar (a question), so they are no longer the reference's own.",
    )


class GeneratedSentenceSchema(BaseModel):
    """Response schema sent to Gemini (no provenance fields)."""

    signs: List[GeneratedSignSchema] = Field(
        description="Ordered list of signs to convey the sentence."
    )
    note: str = Field(
        description="A helpful note about ASL grammar, facial expressions, or performance tips specific to this phrase."
    )


class TranslationSchema(BaseModel):
    """The single translation call's answer (response schema sent to Gemini): the
    gloss sequence and one sign per gloss. No provenance fields: verification is
    decided server-side."""

    asl_gloss_order: str = Field(
        description="The ASL gloss sequence: capitalized glosses, space-separated, following the ASL grammar rules."
    )
    signs: List[GeneratedSignSchema] = Field(
        description="Exactly one sign per gloss in asl_gloss_order, in the same order, with word set to the gloss."
    )
    note: str = Field(
        description="A helpful note about the ASL grammar changes, facial expressions, or performance tips for this phrase."
    )


class SentenceDescriptionSchema(BaseModel):
    signs: List[DescriptionSchema] = Field(
        description="Ordered list of signs to convey the sentence."
    )
    note: str = Field(
        description="A helpful note about ASL grammar, facial expressions, or performance tips specific to this phrase."
    )


class GrammarPlanSchema(BaseModel):
    """The gloss sequence a translation used (state["grammar_plan"]). Built by the
    pipeline from the single call's answer; no longer a model response schema."""

    should_reorder: bool = Field(
        description="True if the English sentence should be reordered to fit the ASL TTC (Time-Topic-Comment) structure, False otherwise."
    )
    asl_gloss_order: str = Field(
        description="The proposed sequence of ASL glosses (words, capitalized and space-separated) following the ASL grammar structure, or the original order if no reordering is needed."
    )


class ASLState(TypedDict):
    """Represents the state flowing through the LangGraph workflow."""

    english_input: str
    translated_input: str
    final_output: SentenceDescriptionSchema
    grammar_plan: GrammarPlanSchema
    error: str
