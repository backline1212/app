"""Backline AI (TDR-0250): a private chat per member per workspace. A message waits as
`pending` until one of the member's own engines claims it - the connector on their
computer, or the worker using their Claude API key - and any change in the answer waits
for the member's approval."""

import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import anthropic
from motor.motor_asyncio import AsyncIOMotorDatabase

from app.core.arq_pool import get_arq_pool
from app.core.encryption import decrypt_secret, encrypt_secret
from app.core.errors import (
    BacklineError,
    ConflictError,
    ExternalServiceError,
    NotFoundError,
    ValidationError,
)
from app.core.permissions import Role, role_allows
from app.core.rate_limit import check_rate_limit
from app.core.redis_client import get_redis
from app.core.session import Session
from app.modules.assistant import engine
from app.modules.assistant.repository import BUSY, AssistantRepository
from app.modules.assistant.schemas import (
    DEFAULT_MODEL,
    AssistantActionOut,
    AssistantApiKeyUpdate,
    AssistantMessageOut,
    AssistantModelUpdate,
    AssistantSend,
    AssistantStateOut,
    ConnectorClaimOut,
    ConnectorJob,
    ConnectorResult,
    ConnectorScriptOut,
    ProposedAction,
    ReplyAction,
    SubmitFixAction,
    UpdateAction,
)
from app.modules.mcp import tools
from app.modules.mcp.schemas import SCOPE_READ, SCOPE_WRITE
from app.modules.mcp.service import McpActor, load_thread, ticket_label
from app.modules.workspaces.repository import MembershipRepository

logger = logging.getLogger("backline.assistant")

MESSAGES_PER_MINUTE = 20
CONNECTOR_REQUESTS_PER_MINUTE = 120
# Part-written answers arrive about once a second while one is being written.
CONNECTOR_PROGRESS_PER_MINUTE = 200
# The connector asks every few seconds; this long without a request means it stopped.
CONNECTOR_ONLINE_SECONDS = 20
UNCLAIMED_AFTER = timedelta(minutes=10)
UNANSWERED_AFTER = timedelta(minutes=5)
HISTORY_MESSAGES = 12
HISTORY_CHARS = 2_000
_CONNECTOR_FILE = Path(__file__).with_name("connector.py")

Db = AsyncIOMotorDatabase[dict[str, Any]]


def _member(session: Session) -> tuple[str, str]:
    assert session.workspace_id is not None  # require_permission + workspace match
    return session.workspace_id, session.user_id


def _online_key(workspace_id: str, user_id: str) -> str:
    return f"assistant:connector:{workspace_id}:{user_id}"


def _actor(workspace_id: str, user_id: str, role: str, *, write: bool = False) -> McpActor:
    return McpActor(
        token_id="assistant",
        user_id=user_id,
        workspace_id=workspace_id,
        role=role,
        scopes=(SCOPE_READ, SCOPE_WRITE) if write else (SCOPE_READ,),
    )


async def _expire(repo: AssistantRepository, workspace_id: str, user_id: str) -> None:
    now = datetime.now(UTC)
    await repo.fail_active(
        workspace_id=workspace_id,
        user_id=user_id,
        status="pending",
        before=now - UNCLAIMED_AFTER,
        error="Nothing picked this up. Check that your connector is running, then ask again.",
    )
    await repo.fail_active(
        workspace_id=workspace_id,
        user_id=user_id,
        status="running",
        before=now - UNANSWERED_AFTER,
        before_field="claimed_at",
        error="The answer didn't arrive. Ask again.",
    )


def _message_out(doc: dict[str, Any]) -> AssistantMessageOut:
    return AssistantMessageOut(
        id=str(doc["_id"]),
        role=doc["role"],
        text=doc["text"],
        status=doc["status"],
        engine=doc["engine"],
        error=doc.get("error"),
        actions=[AssistantActionOut.model_validate(item) for item in doc.get("actions", [])],
        created_at=doc["created_at"],
    )


async def state(db: Db, session: Session) -> AssistantStateOut:
    workspace_id, user_id = _member(session)
    repo = AssistantRepository(db)
    await _expire(repo, workspace_id, user_id)
    settings = await repo.get_settings(workspace_id=workspace_id, user_id=user_id) or {}
    online = bool(await get_redis().exists(_online_key(workspace_id, user_id)))
    if not online:
        # It stops asking for work while it is busy answering.
        online = await repo.has_running_connector_answer(workspace_id=workspace_id, user_id=user_id)
    messages = await repo.list_recent(workspace_id=workspace_id, user_id=user_id)
    return AssistantStateOut(
        messages=[_message_out(doc) for doc in messages],
        connector_online=online,
        api_key_hint=settings.get("api_key_hint"),
        model=settings.get("model", DEFAULT_MODEL),
    )


async def send(db: Db, session: Session, body: AssistantSend) -> None:
    workspace_id, user_id = _member(session)
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:assistant:send:{user_id}",
        limit=MESSAGES_PER_MINUTE,
        window_seconds=60,
    )
    repo = AssistantRepository(db)
    if body.engine == "api":
        settings = await repo.get_settings(workspace_id=workspace_id, user_id=user_id)
        if not settings or not settings.get("api_key_encrypted"):
            raise ValidationError("Add your Claude API key on the AI page first.")
    await _expire(repo, workspace_id, user_id)
    answer = await repo.add_exchange(
        workspace_id=workspace_id,
        user_id=user_id,
        text=body.text,
        engine=body.engine,
    )
    if body.engine == "api":
        try:
            pool = await get_arq_pool()
            await pool.enqueue_job(
                "answer_assistant_message_job", workspace_id, user_id, str(answer["_id"])
            )
        except Exception as exc:
            logger.exception("Could not queue an assistant answer")
            await repo.fail_active(
                workspace_id=workspace_id, user_id=user_id, error="Couldn't start. Try again."
            )
            raise ExternalServiceError("Couldn't start Backline AI. Try again.") from exc


async def cancel(db: Db, session: Session) -> None:
    workspace_id, user_id = _member(session)
    await AssistantRepository(db).fail_active(
        workspace_id=workspace_id, user_id=user_id, error="Cancelled."
    )


async def clear(db: Db, session: Session) -> None:
    workspace_id, user_id = _member(session)
    await AssistantRepository(db).clear(workspace_id=workspace_id, user_id=user_id)


async def _build_prompt(db: Db, answer: dict[str, Any]) -> str:
    history = await AssistantRepository(db).list_recent(
        workspace_id=answer["workspace_id"], user_id=answer["user_id"]
    )
    earlier: list[str] = []
    question: dict[str, Any] | None = None
    for doc in history:
        if doc["_id"] == answer.get("question_id"):
            question = doc
            break
        if doc["status"] != "done" or not doc["text"]:
            continue
        speaker = "Member" if doc["role"] == "user" else "Backline AI"
        notes = "".join(
            f"\n[Proposed {a['type']} on {a['ticket_label']}: {a['status']}]"
            for a in doc.get("actions", [])
        )
        earlier.append(f"{speaker}: {doc['text'][:HISTORY_CHARS]}{notes}")
    if question is None:
        raise NotFoundError("That message is gone.")
    lines: list[str] = []
    if earlier:
        lines += ["Conversation so far, oldest first:", *earlier[-HISTORY_MESSAGES:], ""]
    lines += ["The member's new message:", question["text"]]
    return "\n".join(lines)


async def _action_doc(
    db: Db, actor: McpActor, index: int, action: ProposedAction
) -> dict[str, Any] | None:
    """Pins the proposal to the exact ticket now, so approving it can't hit another."""
    try:
        thread = await load_thread(
            db, workspace_id=actor.workspace_id, ref=action.ticket, viewer=actor.session
        )
    except BacklineError:
        return None
    first_line = next((line for line in thread.comment.body.splitlines() if line.strip()), "")
    doc: dict[str, Any] = {
        "id": str(index),
        "type": action.type,
        "status": "proposed",
        "comment_id": thread.comment.id,
        "ticket_label": ticket_label(thread.comment),
        "ticket_title": first_line.strip()[:120],
    }
    if isinstance(action, ReplyAction):
        doc |= {"message": action.message, "visibility": action.visibility}
    elif isinstance(action, UpdateAction):
        doc |= {"new_status": action.status, "priority": action.priority}
    elif isinstance(action, SubmitFixAction):
        doc |= {
            "message": action.summary,
            "preview_url": action.preview_url,
            "change_url": action.change_url,
        }
    return doc


async def _complete(db: Db, actor: McpActor, message_id: str, raw: str) -> None:
    text, proposals, unreadable = engine.parse_answer(raw)
    actions: list[dict[str, Any]] = []
    for index, proposal in enumerate(proposals):
        doc = await _action_doc(db, actor, index, proposal)
        if doc is None:
            unreadable += 1
        else:
            actions.append(doc)
    if unreadable:
        text += f"\n\n({unreadable} proposed change(s) couldn't be read, so they were left out.)"
    if not text and not actions:
        await AssistantRepository(db).finish(
            workspace_id=actor.workspace_id,
            user_id=actor.user_id,
            message_id=message_id,
            status="failed",
            error="The answer came back empty. Ask again.",
        )
        return
    await AssistantRepository(db).finish(
        workspace_id=actor.workspace_id,
        user_id=actor.user_id,
        message_id=message_id,
        status="done",
        text=text.strip(),
        actions=actions,
    )


async def answer_with_api(db: Db, *, workspace_id: str, user_id: str, message_id: str) -> None:
    """The worker's half of the "api" engine."""
    repo = AssistantRepository(db)
    answer = await repo.claim(
        workspace_id=workspace_id, user_id=user_id, engine="api", message_id=message_id
    )
    if answer is None:
        return
    try:
        member = await MembershipRepository(db).find(workspace_id=workspace_id, user_id=user_id)
        if member is None or not role_allows("comment:view_team", Role(member["role"])):
            raise ValidationError("You no longer have access to this workspace.")
        settings = await repo.get_settings(workspace_id=workspace_id, user_id=user_id)
        if not settings or not settings.get("api_key_encrypted"):
            raise ValidationError("Add your Claude API key on the AI page first.")
        actor = _actor(workspace_id, user_id, member["role"])

        async def on_progress(text: str) -> bool:
            return await repo.set_progress(
                workspace_id=workspace_id, user_id=user_id, message_id=message_id, text=text
            )

        raw = await engine.answer_with_claude(
            db,
            actor,
            api_key=decrypt_secret(settings["api_key_encrypted"]),
            model=settings.get("model", DEFAULT_MODEL),
            prompt=await _build_prompt(db, answer),
            on_progress=on_progress,
        )
        await _complete(db, actor, message_id, raw)
    except Exception as exc:
        if not isinstance(exc, BacklineError):
            logger.exception("Assistant answer failed")
        await repo.finish(
            workspace_id=workspace_id,
            user_id=user_id,
            message_id=message_id,
            status="failed",
            error=exc.message if isinstance(exc, BacklineError) else "Something went wrong.",
        )


async def _connector_rate_limit(actor: McpActor) -> None:
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:assistant:connector:{actor.token_id}",
        limit=CONNECTOR_REQUESTS_PER_MINUTE,
        window_seconds=60,
    )


async def connector_claim(db: Db, actor: McpActor) -> ConnectorClaimOut:
    """A key only ever receives its own owner's questions in its own workspace."""
    await _connector_rate_limit(actor)
    await get_redis().set(
        _online_key(actor.workspace_id, actor.user_id), "1", ex=CONNECTOR_ONLINE_SECONDS
    )
    repo = AssistantRepository(db)
    await _expire(repo, actor.workspace_id, actor.user_id)
    answer = await repo.claim(
        workspace_id=actor.workspace_id, user_id=actor.user_id, engine="connector"
    )
    if answer is None:
        return ConnectorClaimOut(job=None)
    return ConnectorClaimOut(
        job=ConnectorJob(
            id=str(answer["_id"]),
            system=engine.SYSTEM_PROMPT,
            prompt=await _build_prompt(db, answer),
        )
    )


async def connector_result(db: Db, actor: McpActor, job_id: str, body: ConnectorResult) -> None:
    await _connector_rate_limit(actor)
    repo = AssistantRepository(db)
    answer = await repo.find(
        workspace_id=actor.workspace_id, user_id=actor.user_id, message_id=job_id
    )
    if answer is None or answer["engine"] != "connector" or answer["status"] != "running":
        raise ConflictError("That question is no longer waiting for an answer.")
    if body.status == "failed":
        await repo.finish(
            workspace_id=actor.workspace_id,
            user_id=actor.user_id,
            message_id=job_id,
            status="failed",
            error=body.error or "Your computer couldn't answer.",
        )
        return
    await _complete(db, actor, job_id, body.text)


async def connector_progress(db: Db, actor: McpActor, job_id: str, text: str) -> None:
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:assistant:progress:{actor.token_id}",
        limit=CONNECTOR_PROGRESS_PER_MINUTE,
        window_seconds=60,
    )
    repo = AssistantRepository(db)
    answer = await repo.find(
        workspace_id=actor.workspace_id, user_id=actor.user_id, message_id=job_id
    )
    saved = (
        answer is not None
        and answer["engine"] == "connector"
        and await repo.set_progress(
            workspace_id=actor.workspace_id,
            user_id=actor.user_id,
            message_id=job_id,
            text=engine.visible_text(text),
        )
    )
    if not saved:
        # Tells the connector to stop: cancelled, cleared or expired.
        raise ConflictError("That question is no longer waiting for an answer.")


async def decide_action(
    db: Db, session: Session, message_id: str, action_id: str, *, approve: bool
) -> None:
    workspace_id, user_id = _member(session)
    repo = AssistantRepository(db)
    message = await repo.find(workspace_id=workspace_id, user_id=user_id, message_id=message_id)
    action = next((a for a in (message or {}).get("actions", []) if a["id"] == action_id), None)
    if action is None:
        raise NotFoundError("That proposed change no longer exists.")
    claimed = await repo.claim_action(
        workspace_id=workspace_id,
        user_id=user_id,
        message_id=message_id,
        action_id=action_id,
        status="running" if approve else "dismissed",
    )
    if not claimed:
        raise ConflictError(BUSY if action["status"] == "running" else "Already decided.")
    if not approve:
        return
    # The person approving is the author; their own role still limits what runs.
    actor = _actor(workspace_id, user_id, session.role or "", write=True)
    try:
        if action["type"] == "reply_to_ticket":
            result = await tools.reply_to_ticket(
                db,
                actor,
                ticket=action["comment_id"],
                message=action["message"],
                visibility=action["visibility"],
            )
        elif action["type"] == "update_ticket":
            result = await tools.update_ticket(
                db,
                actor,
                ticket=action["comment_id"],
                status=action.get("new_status"),
                priority=action.get("priority"),
            )
        else:
            result = await tools.submit_fix(
                db,
                actor,
                ticket=action["comment_id"],
                summary=action["message"],
                preview_url=action.get("preview_url"),
                change_url=action.get("change_url"),
            )
        status = "done"
    except BacklineError as exc:
        status, result = "failed", exc.message
    except Exception:
        logger.exception("Approved assistant change failed")
        status, result = "failed", "Something went wrong. Check the ticket before retrying."
    await repo.set_action_result(
        workspace_id=workspace_id,
        user_id=user_id,
        message_id=message_id,
        action_id=action_id,
        status=status,
        # The tool text names reply ids for agents; people don't need them.
        result=result.split("; id `")[0] + ")." if "; id `" in result else result,
    )


async def save_api_key(db: Db, session: Session, body: AssistantApiKeyUpdate) -> None:
    workspace_id, user_id = _member(session)
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:assistant:api-key:{user_id}",
        limit=10,
        window_seconds=60,
    )
    try:
        async with anthropic.AsyncAnthropic(
            api_key=body.api_key, timeout=15.0, max_retries=1
        ) as client:
            # Free to call, and fails for a key Anthropic doesn't accept.
            await client.models.retrieve(body.model)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
        raise ValidationError("Anthropic rejected that API key.") from exc
    except anthropic.NotFoundError as exc:
        raise ValidationError("That key can't use this model. Choose another one.") from exc
    except anthropic.APIError as exc:
        raise ExternalServiceError("Couldn't check the key with Anthropic. Try again.") from exc
    await AssistantRepository(db).save_settings(
        workspace_id=workspace_id,
        user_id=user_id,
        values={
            "api_key_encrypted": encrypt_secret(body.api_key),
            "api_key_hint": body.api_key[-4:],
            "model": body.model,
        },
    )


async def set_model(db: Db, session: Session, body: AssistantModelUpdate) -> None:
    workspace_id, user_id = _member(session)
    await AssistantRepository(db).save_settings(
        workspace_id=workspace_id, user_id=user_id, values={"model": body.model}
    )


async def remove_api_key(db: Db, session: Session) -> None:
    workspace_id, user_id = _member(session)
    await AssistantRepository(db).remove_api_key(workspace_id=workspace_id, user_id=user_id)


def connector_script() -> ConnectorScriptOut:
    return ConnectorScriptOut(
        filename="backline_connector.py",
        content=_CONNECTOR_FILE.read_text(encoding="utf-8"),
    )
