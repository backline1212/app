from typing import Any

from app.core.db import get_db
from app.modules.assistant.service import answer_with_api


async def answer_assistant_message_job(
    ctx: dict[str, Any], workspace_id: str, user_id: str, message_id: str
) -> None:
    """Answers one Backline AI message with the member's own Claude API key (TDR-0250)."""
    await answer_with_api(
        get_db(), workspace_id=workspace_id, user_id=user_id, message_id=message_id
    )
