"""
Tests for API endpoints
"""

import pytest
from httpx import AsyncClient


class TestHealthEndpoint:
    """Test health check endpoint"""

    @pytest.mark.asyncio
    async def test_health_check(self, client: AsyncClient):
        """Test that health endpoint returns correct response"""
        response = await client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "healthy"
        assert "environment" in data
        assert "app_name" in data


class TestTranslationEndpoint:
    """Test translation endpoint"""

    @pytest.mark.asyncio
    async def test_translate_missing_text(self, client: AsyncClient):
        """Test translation with missing text"""
        response = await client.post("/api/translate", json={})
        assert response.status_code == 422  # Validation error

    @pytest.mark.asyncio
    async def test_translate_empty_text(self, client: AsyncClient):
        """Test translation with empty text"""
        response = await client.post("/api/translate", json={"text": ""})
        assert response.status_code == 422  # Validation error

    # Successful translation is covered in tests/test_security.py::TestTranslate


class TestFeedbackEndpoint:
    """Test feedback endpoints"""

    @pytest.mark.asyncio
    async def test_submit_feedback_success(self, client: AsyncClient):
        """Test successful feedback submission"""
        feedback_data = {
            "query": "hello",
            "rating": "up",
            "feedback_text": "Great translation!",
        }
        response = await client.post("/api/feedback", json=feedback_data)
        assert response.status_code == 200
        data = response.json()
        assert data["success"] is True
        assert "message" in data

    @pytest.mark.asyncio
    async def test_submit_feedback_invalid_rating(self, client: AsyncClient):
        """Test feedback with invalid rating"""
        feedback_data = {"query": "hello", "rating": "invalid", "feedback_text": "Test"}
        response = await client.post("/api/feedback", json=feedback_data)
        assert response.status_code == 422  # Validation error

    @pytest.mark.asyncio
    async def test_submit_general_feedback_success(self, client: AsyncClient):
        """Test successful general feedback submission"""
        feedback_data = {
            "category": "bug",
            "feedback_text": "Found a bug in the search feature",
            "email": "test@example.com",
        }
        response = await client.post("/api/feedback/general", json=feedback_data)
        assert response.status_code == 200
        data = response.json()
        assert data["success"] is True

    @pytest.mark.asyncio
    async def test_get_feedback_stats(self, client: AsyncClient):
        """Test getting feedback statistics"""
        response = await client.get("/api/feedback/stats")
        assert response.status_code == 200
        data = response.json()
        assert "total_feedback" in data


class TestRateLimiting:
    """Test rate limiting"""

    @pytest.mark.asyncio
    async def test_rate_limit_not_exceeded(self, client: AsyncClient):
        """Test that normal usage doesn't trigger rate limit"""
        # Make a few requests (should be under limit)
        for _ in range(3):
            response = await client.get("/health")
            assert response.status_code == 200


class TestInputValidation:
    """Whitespace is not content: it must not reach Gemini, use quota or count as feedback."""

    async def test_whitespace_only_translation_is_rejected(self, client):
        assert (await client.post("/api/translate", json={"text": "    "})).status_code == 422

    async def test_whitespace_padded_general_feedback_needs_ten_real_characters(self, client):
        r = await client.post("/api/feedback/general", json={"category": "bug", "feedback_text": "  short    "})
        assert r.status_code == 422

    async def test_email_must_look_like_an_address(self, client):
        r = await client.post(
            "/api/feedback/general",
            json={"category": "bug", "feedback_text": "The camera froze on me", "email": "not-an-email"},
        )
        assert r.status_code == 422


async def test_admin_feedback_timestamps_carry_utc_offset(client, monkeypatch):
    from config import get_settings
    import auth

    monkeypatch.setattr(get_settings(), "admin_password", "pw")
    auth._failed_attempts.clear()
    await client.post("/api/feedback/general", json={"category": "bug", "feedback_text": "The camera froze on me"})
    r = await client.get("/api/admin/feedback", headers={"X-Admin-Password": "pw"})
    stamp = r.json()["items"][0]["timestamp"]
    assert stamp.endswith("+00:00")
