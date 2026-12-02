import json
import logging
import os
import tempfile
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

logger = logging.getLogger("self_learning_agent.memory")

MEMORY_FILE = "data/memory.json"


def _resolve_memory_file(file_path: Optional[str] = None) -> str:
    """Resolve memory file path dynamically to respect runtime environment overrides."""
    if file_path:
        return file_path
    env_path = os.getenv("MEMORY_FILE")
    if env_path:
        return env_path
    return MEMORY_FILE


def current_timestamp() -> str:
    """Return ISO 8601 UTC timestamp."""
    return datetime.now(timezone.utc).isoformat()


def load_memories(user_id: str, file_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Safely load memories for a specific user.
    Handles missing file, directory, and JSON corruption gracefully.
    """
    if not user_id or not user_id.strip():
        return []

    target_file = _resolve_memory_file(file_path)
    if not os.path.exists(target_file):
        return []

    try:
        with open(target_file, "r", encoding="utf-8") as file:
            data = json.load(file)
            if not isinstance(data, dict):
                logger.warning(f"Memory file {target_file} does not contain a JSON object. Returning empty list.")
                return []
            user_memories = data.get(user_id, [])
            return user_memories if isinstance(user_memories, list) else []
    except (json.JSONDecodeError, OSError) as e:
        logger.error(f"Error loading memories from {target_file}: {e}")
        return []


def _atomic_write_json(file_path: str, data: Dict[str, Any]) -> None:
    """Safely write JSON using an atomic replace to prevent corrupting state."""
    dir_name = os.path.dirname(file_path) or "."
    os.makedirs(dir_name, exist_ok=True)

    temp_fd, temp_path = tempfile.mkstemp(dir=dir_name, prefix="mem_", suffix=".tmp")
    try:
        with open(temp_fd, "w", encoding="utf-8") as file:
            json.dump(data, file, indent=4, ensure_ascii=False)
        os.replace(temp_path, file_path)
    except Exception as e:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass
        raise e


def save_memory(user_id: str, memory: Dict[str, Any], file_path: Optional[str] = None) -> bool:
    """
    Save or update a memory item for a user.
    - Prevents duplicates based on exact content match.
    - Updates existing memory if the same specific (non-general) type and scope match.
    - Atomically updates the JSON file.
    """
    if not user_id or not memory or not isinstance(memory, dict):
        return False

    content = str(memory.get("content", "")).strip()
    if not content:
        return False

    target_file = _resolve_memory_file(file_path)
    dir_name = os.path.dirname(target_file) or "."
    os.makedirs(dir_name, exist_ok=True)

    data: Dict[str, Any] = {}
    if os.path.exists(target_file):
        try:
            with open(target_file, "r", encoding="utf-8") as file:
                loaded = json.load(file)
                if isinstance(loaded, dict):
                    data = loaded
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f"Corrupted or unreadable memory file {target_file}: {e}. Backing up.")
            try:
                os.rename(target_file, f"{target_file}.corrupt.{int(datetime.now().timestamp())}")
            except OSError:
                pass
            data = {}

    if user_id not in data or not isinstance(data[user_id], list):
        data[user_id] = []

    existing_memories: List[Dict[str, Any]] = data[user_id]
    now = current_timestamp()

    mem_copy = dict(memory)
    mem_copy["content"] = content
    mem_copy["created_at"] = mem_copy.get("created_at", now)
    mem_copy["updated_at"] = now
    mem_copy["importance"] = float(mem_copy.get("importance", 0.0))
    mem_copy["confidence"] = float(mem_copy.get("confidence", mem_copy["importance"]))
    mem_copy["type"] = str(mem_copy.get("type", "preference")).strip()
    mem_copy["scope"] = str(mem_copy.get("scope", "general")).strip()

    target_content_lower = content.lower()
    target_type = mem_copy["type"]
    target_scope_lower = mem_copy["scope"].lower()

    updated = False
    for index, existing in enumerate(existing_memories):
        exist_content = str(existing.get("content", "")).strip().lower()
        exist_type = str(existing.get("type", "")).strip()
        exist_scope = str(existing.get("scope", "")).strip().lower()

        if exist_content == target_content_lower:
            existing["updated_at"] = now
            existing["importance"] = max(float(existing.get("importance", 0.0)), mem_copy["importance"])
            existing["confidence"] = max(float(existing.get("confidence", 0.0)), mem_copy["confidence"])
            existing_memories[index] = existing
            updated = True
            break

        # Replace outdated memory only for specific (non-empty, non-general) scopes
        if target_scope_lower and target_scope_lower != "general":
            if exist_type == target_type and exist_scope == target_scope_lower:
                mem_copy["created_at"] = existing.get("created_at", now)
                mem_copy["last_used_at"] = existing.get("last_used_at", None)
                existing_memories[index] = mem_copy
                updated = True
                break

    if not updated:
        mem_copy["last_used_at"] = None
        existing_memories.append(mem_copy)

    try:
        _atomic_write_json(target_file, data)
        return True
    except Exception as e:
        logger.error(f"Failed to atomically write memory store: {e}")
        return False


def get_all_memories(user_id: str, file_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return all stored memories for a user."""
    return load_memories(user_id, file_path=file_path)


def mark_memory_used(user_id: str, memory_content: str, file_path: Optional[str] = None) -> None:
    """Record that a specific memory was retrieved and applied."""
    target_file = _resolve_memory_file(file_path)
    if not user_id or not memory_content or not os.path.exists(target_file):
        return

    try:
        with open(target_file, "r", encoding="utf-8") as file:
            data = json.load(file)
    except (json.JSONDecodeError, OSError):
        return

    if not isinstance(data, dict):
        return

    memories = data.get(user_id, [])
    if not isinstance(memories, list):
        return

    target = memory_content.strip().lower()
    matched = False
    for memory in memories:
        if str(memory.get("content", "")).strip().lower() == target:
            memory["last_used_at"] = current_timestamp()
            matched = True
            break

    if matched:
        try:
            _atomic_write_json(target_file, data)
        except Exception as e:
            logger.error(f"Failed to update last_used_at in memory store: {e}")
