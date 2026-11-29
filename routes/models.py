"""
Pydantic request and response models for all API routes.
"""

from typing import Optional, List
from pydantic import BaseModel, ConfigDict, Field


class TranslateRequest(BaseModel):
    # Surrounding spaces are dropped before the length checks: "   " is empty,
    # not a translation that costs a quota slot and two Gemini calls
    model_config = ConfigDict(str_strip_whitespace=True)

    text: str = Field(
        ..., min_length=1, max_length=500, description="English phrase to translate"
    )


class SignResponse(BaseModel):
    word: str
    simple_description: str = ""
    hand_shape: str
    location: str
    movement: str
    non_manual_markers: str
    is_fingerspelled: bool = False
    fingerspell_letters: List[str] = []
    kb_verified: bool = False
    face_from_sentence: bool = False


class TranslateResponse(BaseModel):
    query: str
    signs: List[SignResponse]
    note: str
    asl_gloss_order: str = ""


class FeedbackRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    query: str = Field(..., min_length=1, max_length=500)
    rating: str = Field(..., pattern="^(up|down)$")
    feedback_text: Optional[str] = Field(None, max_length=1000)


class FeedbackResponse(BaseModel):
    success: bool
    message: str


class GeneralFeedbackRequest(BaseModel):
    # Ten spaces are not ten characters of feedback
    model_config = ConfigDict(str_strip_whitespace=True)

    category: str = Field(..., pattern="^(bug|feature|general|ui_ux)$")
    feedback_text: str = Field(..., min_length=10, max_length=2000)
    # A plausible address, not full RFC 5322: it is only used to reply
    email: Optional[str] = Field(None, max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
