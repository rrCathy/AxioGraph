"""Runtime AI configuration, set from the frontend settings dialog.

Precedence per key: app_settings row (saved via PUT /api/settings, survives
restarts — it lives in the local SQLite db) > backend/.env default. Keys not
in ALLOWED are rejected at the router; unknown .env keys were already ignored
by config.Settings.

The api_key is never returned in clear text: GET masks it, and an empty PUT
value means "keep the stored key" so the dialog can submit the form without
re-typing secrets. A PUT of null deletes the override row (back to .env).
"""

from database import get_db

ALLOWED = {
    "freeapi_base_url",
    "freeapi_api_key",
    "freeapi_model",
    "freeapi_vision_model",
    "freeapi_embedding_model",
}

SECRET = {"freeapi_api_key"}

_cache: dict[str, str] = {}


def _load_cache() -> None:
    if _cache:
        return
    conn = get_db()
    try:
        for row in conn.execute("SELECT key, value FROM app_settings"):
            _cache[row["key"]] = row["value"]
    finally:
        conn.close()


def invalidate() -> None:
    """Drop the cache after a write; also resets the embed client."""
    _cache.clear()
    try:
        from services.embed import reset_client
        reset_client()
    except ImportError:
        pass


def get_effective(key: str) -> str:
    """DB override if set, else the .env/config default."""
    if key not in ALLOWED:
        raise ValueError(f"unknown setting: {key}")
    _load_cache()
    override = _cache.get(key, "")
    if override:
        return override
    from config import settings
    return getattr(settings, key)


def get_all_masked() -> dict[str, str]:
    """Current values for the dialog; the key shows only its tail."""
    out = {}
    for key in sorted(ALLOWED):
        value = get_effective(key)
        if key in SECRET and value:
            shown = value if len(value) <= 8 else value[:2] + "…" + value[-4:]
            out[key] = shown
        else:
            out[key] = value
    return out


def update(values: dict[str, str | None]) -> None:
    """Apply the dialog form: string sets the override, null clears it back
    to the .env default. Empty strings are stored as-is except for the
    secret, where empty means 'unchanged' (dialog resubmits masked text)."""
    unknown = set(values) - ALLOWED
    if unknown:
        raise ValueError(f"unknown settings: {sorted(unknown)}")
    conn = get_db()
    try:
        for key, value in values.items():
            if value is None:
                conn.execute("DELETE FROM app_settings WHERE key = ?", (key,))
                _cache.pop(key, None)
            elif key in SECRET and not value:
                continue  # masked placeholder round-trip: keep stored secret
            else:
                conn.execute(
                    "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)",
                    (key, value))
                _cache[key] = value
        conn.commit()
    finally:
        conn.close()
    invalidate()
