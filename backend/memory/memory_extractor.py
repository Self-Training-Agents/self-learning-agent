import json
import logging
from typing import Dict, Any

from backend.config import (
    get_client,
    MODEL_NAME,
    is_gemini_configured,
    call_with_retry,
    sanitize_error_message,
)

logger = logging.getLogger("self_learning_agent.extractor")

EXTRACTION_PROMPT = """You are a memory extraction system for a personal AI assistant.

Analyze the user's message and identify information that is useful
for future conversations.

Remember:
- preferences (e.g. programming languages, formats, tools, styles)
- interests
- goals
- skills
- habits
- stable personal context

Do not remember:
- greetings
- temporary requests or transient questions
- general facts or queries like "what is python"
- information that is not about the user

Return ONLY valid JSON using exactly this structure:

{
    "should_remember": true,
    "content": "User prefers Java for competitive programming.",
    "type": "preference",
    "scope": "competitive programming",
    "importance": 0.9
}

The "type" must be one of:
"preference", "interest", "goal", "skill", "habit", "personal_context"

"importance" must be a number between 0.0 and 1.0.

If nothing should be remembered, return:

{
    "should_remember": false,
    "content": "",
    "type": "",
    "scope": "",
    "importance": 0.0
}
"""

_FALLBACK: Dict[str, Any] = {
    "should_remember": False,
    "content": "",
    "type": "",
    "scope": "",
    "importance": 0.0,
}


def extract_memory(user_message: str) -> dict:
    """
    Sends a user message to Gemini (with retry/backoff) and extracts any long-term memory
    worth saving about the user.
    """
    if not user_message or not user_message.strip():
        return _FALLBACK.copy()

    if not is_gemini_configured():
        logger.debug("Gemini not configured; skipping memory extraction.")
        return _FALLBACK.copy()

    try:
        from google.genai import types

        client = get_client()

        def _call():
            return client.models.generate_content(
                model=MODEL_NAME,
                contents=user_message,
                config=types.GenerateContentConfig(
                    system_instruction=EXTRACTION_PROMPT,
                    temperature=0.0,
                ),
            )

        response = call_with_retry(_call, operation_name="gemini_extract_memory")

        if not response or not hasattr(response, "text") or not response.text:
            return _FALLBACK.copy()

        text = response.text.strip()
        if "```" in text:
            parts = text.split("```")
            if len(parts) >= 2:
                inner = parts[1]
                if inner.lower().startswith("json"):
                    inner = inner[4:]
                text = inner.strip()

        parsed = json.loads(text)
        if not isinstance(parsed, dict):
            return _FALLBACK.copy()

        return {
            "should_remember": bool(parsed.get("should_remember", False)),
            "content": str(parsed.get("content", "")).strip(),
            "type": str(parsed.get("type", "")).strip(),
            "scope": str(parsed.get("scope", "")).strip(),
            "importance": max(0.0, min(1.0, float(parsed.get("importance", 0.0)))),
        }
    except Exception as e:
        logger.warning(f"Memory extraction failed gracefully: {sanitize_error_message(e)}")
        return _FALLBACK.copy()
