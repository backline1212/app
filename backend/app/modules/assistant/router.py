from fastapi import APIRouter, Depends, Response
from fastapi.security import HTTPAuthorizationCredentials

from app.core.db import get_db
from app.core.errors import AuthenticationError
from app.core.permissions import require_permission
from app.core.session import Session, bearer_scheme, require_workspace_match
from app.modules.assistant import service
from app.modules.assistant.schemas import (
    AssistantActionDecision,
    AssistantApiKeyUpdate,
    AssistantModelUpdate,
    AssistantSend,
    AssistantStateOut,
    ConnectorClaimOut,
    ConnectorProgress,
    ConnectorResult,
    ConnectorScriptOut,
)
from app.modules.mcp import service as mcp_service
from app.modules.mcp.service import McpActor

router = APIRouter(tags=["assistant"])

# The assistant reads team content, so it is for the same people who can.
_member = require_permission("comment:view_team")


async def _workspace_member(workspace_id: str, session: Session = Depends(_member)) -> Session:
    require_workspace_match(session, workspace_id)
    return session


async def _connector(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> McpActor:
    """The connector signs in with the member's Backline API key, the same key their
    other agents use; membership and role are re-checked on every request."""
    actor = (
        await mcp_service.verify_bearer_token(get_db(), credentials.credentials)
        if credentials
        else None
    )
    if actor is None:
        raise AuthenticationError("That Backline API key isn't valid.")
    return actor


@router.get("/workspaces/{workspace_id}/assistant", response_model=AssistantStateOut)
async def get_assistant(session: Session = Depends(_workspace_member)) -> AssistantStateOut:
    return await service.state(get_db(), session)


@router.post("/workspaces/{workspace_id}/assistant/messages", status_code=204)
async def send_message(
    body: AssistantSend, session: Session = Depends(_workspace_member)
) -> Response:
    await service.send(get_db(), session, body)
    return Response(status_code=204)


@router.delete("/workspaces/{workspace_id}/assistant/messages", status_code=204)
async def clear_chat(session: Session = Depends(_workspace_member)) -> Response:
    await service.clear(get_db(), session)
    return Response(status_code=204)


@router.post("/workspaces/{workspace_id}/assistant/cancel", status_code=204)
async def cancel_answer(session: Session = Depends(_workspace_member)) -> Response:
    await service.cancel(get_db(), session)
    return Response(status_code=204)


@router.post(
    "/workspaces/{workspace_id}/assistant/messages/{message_id}/actions/{action_id}",
    status_code=204,
)
async def decide_action(
    message_id: str,
    action_id: str,
    body: AssistantActionDecision,
    session: Session = Depends(_workspace_member),
) -> Response:
    await service.decide_action(
        get_db(), session, message_id, action_id, approve=body.decision == "approve"
    )
    return Response(status_code=204)


@router.put("/workspaces/{workspace_id}/assistant/api-key", status_code=204)
async def save_api_key(
    body: AssistantApiKeyUpdate, session: Session = Depends(_workspace_member)
) -> Response:
    await service.save_api_key(get_db(), session, body)
    return Response(status_code=204)


@router.put("/workspaces/{workspace_id}/assistant/model", status_code=204)
async def set_model(
    body: AssistantModelUpdate, session: Session = Depends(_workspace_member)
) -> Response:
    await service.set_model(get_db(), session, body)
    return Response(status_code=204)


@router.delete("/workspaces/{workspace_id}/assistant/api-key", status_code=204)
async def remove_api_key(session: Session = Depends(_workspace_member)) -> Response:
    await service.remove_api_key(get_db(), session)
    return Response(status_code=204)


@router.get(
    "/workspaces/{workspace_id}/assistant/connector-script",
    response_model=ConnectorScriptOut,
)
async def connector_script(
    session: Session = Depends(_workspace_member),
) -> ConnectorScriptOut:
    return service.connector_script()


@router.post("/assistant/connector/claim", response_model=ConnectorClaimOut)
async def connector_claim(actor: McpActor = Depends(_connector)) -> ConnectorClaimOut:
    return await service.connector_claim(get_db(), actor)


@router.post("/assistant/connector/jobs/{job_id}/progress", status_code=204)
async def connector_progress(
    job_id: str, body: ConnectorProgress, actor: McpActor = Depends(_connector)
) -> Response:
    await service.connector_progress(get_db(), actor, job_id, body.text)
    return Response(status_code=204)


@router.post("/assistant/connector/jobs/{job_id}", status_code=204)
async def connector_result(
    job_id: str, body: ConnectorResult, actor: McpActor = Depends(_connector)
) -> Response:
    await service.connector_result(get_db(), actor, job_id, body)
    return Response(status_code=204)
