"""AI configuration endpoints for the frontend settings dialog.

GET returns current values with the api key masked; PUT accepts
{key: value|null} (string saves an override, null clears it back to
.env, omitted keys are untouched). The dialog's "test connection"
button reuses GET /api/health/llm — no separate probe route needed.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from services import runtime_settings

router = APIRouter(prefix="/api/settings", tags=["settings"])


class SettingsUpdate(BaseModel):
    values: dict[str, str | None]


@router.get("")
def read_settings():
    return runtime_settings.get_all_masked()


@router.put("")
def write_settings(body: SettingsUpdate):
    try:
        runtime_settings.update(body.values)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return runtime_settings.get_all_masked()
