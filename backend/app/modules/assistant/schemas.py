from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from app.core.text import Trimmed
from app.modules.comments.schemas import Priority, Status

# "connector": an agent on the member's own computer answers. "api": Backline calls the
# Claude API with the member's own key. Backline supplies no model either way (TDR-0254).
Engine = Literal["connector", "api"]
AssistantModel = Literal["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
DEFAULT_MODEL: AssistantModel = "claude-opus-5-5"
MessageStatus = Literal["pending", "running", "done", "failed"]
ActionType = Literal["reply_to_ticket", "update_ticket", "submit_fix"]
ActionStatus = Literal["proposed", "running", "done", "failed", "dismissed"]
TicketText = Annotated[str, Field(min_length=1, max_length=100)]


class ReplyAction(BaseModel):
    type: Literal["reply_to_ticket"]
    ticket: TicketText
    message: Trimmed = Field(min_length=1, max_length=10_000)
    visibility: Literal["team", "client"] = "team"


class UpdateAction(BaseModel):
    type: Literal["update_ticket"]
    ticket: TicketText
    status: Status | None = None
    priority: Priority | None = None

    @model_validator(mode="after")
    def _changes_something(self) -> "UpdateAction":
        if self.status is None and self.priority is None:
            raise ValueError("Nothing to change.")
        return self


class SubmitFixAction(BaseModel):
    type: Literal["submit_fix"]
    ticket: TicketText
    summary: Trimmed = Field(min_length=1, max_length=4_000)
    preview_url: str | None = Field(default=None, max_length=2_000)
    change_url: str | None = Field(default=None, max_length=2_000)


ProposedAction = Annotated[
    ReplyAction | UpdateAction | SubmitFixAction, Field(discriminator="type")
]


class AssistantActionOut(BaseModel):
    """A change the assistant proposed. Nothing happens until the member approves it."""

    id: str
    type: ActionType
    status: ActionStatus
    ticket_label: str
    ticket_title: str
    message: str | None = None
    visibility: Literal["team", "client"] | None = None
    new_status: Status | None = None
    priority: Priority | None = None
    preview_url: str | None = None
    change_url: str | None = None
    result: str | None = None


class AssistantMessageOut(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    text: str
    status: MessageStatus
    engine: Engine
    error: str | None = None
    actions: list[AssistantActionOut] = Field(default_factory=list)
    created_at: datetime


class AssistantStateOut(BaseModel):
    messages: list[AssistantMessageOut]
    connector_online: bool
    # Last four characters of the saved Claude API key; the key itself is never returned.
    api_key_hint: str | None
    model: AssistantModel


class AssistantSend(BaseModel):
    text: Trimmed = Field(min_length=1, max_length=4_000)
    engine: Engine


class AssistantApiKeyUpdate(BaseModel):
    api_key: Trimmed = Field(min_length=20, max_length=300)
    model: AssistantModel = DEFAULT_MODEL


class AssistantModelUpdate(BaseModel):
    model: AssistantModel


class AssistantActionDecision(BaseModel):
    decision: Literal["approve", "dismiss"]


class ConnectorScriptOut(BaseModel):
    filename: str
    content: str


class ConnectorJob(BaseModel):
    id: str
    system: str
    prompt: str


class ConnectorClaimOut(BaseModel):
    job: ConnectorJob | None


class ConnectorProgress(BaseModel):
    text: str = Field(max_length=40_000)


class ConnectorResult(BaseModel):
    status: Literal["done", "failed"]
    text: str = Field(default="", max_length=40_000)
    error: str = Field(default="", max_length=500)
