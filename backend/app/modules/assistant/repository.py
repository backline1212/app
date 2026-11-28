from datetime import UTC, datetime
from typing import Any

from motor.motor_asyncio import AsyncIOMotorDatabase
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.core.errors import ConflictError
from app.core.mongo_utils import to_object_id

BUSY = "Backline AI is still answering your last message."


class AssistantRepository:
    """`assistant_messages` (one private chat per member per workspace) and
    `assistant_settings` (that member's own Claude API key, encrypted). `active` is set
    only while an answer is pending or running; a partial unique index on it allows one
    at a time per chat."""

    def __init__(self, db: AsyncIOMotorDatabase[dict[str, Any]]) -> None:
        self.db = db

    async def list_recent(
        self, *, workspace_id: str, user_id: str, limit: int = 60
    ) -> list[dict[str, Any]]:
        cursor = (
            self.db.assistant_messages.find({"workspace_id": workspace_id, "user_id": user_id})
            .sort([("created_at", -1), ("_id", -1)])
            .limit(limit)
        )
        return [doc async for doc in cursor][::-1]

    async def find(
        self, *, workspace_id: str, user_id: str, message_id: str
    ) -> dict[str, Any] | None:
        oid = to_object_id(message_id)
        if oid is None:
            return None
        return await self.db.assistant_messages.find_one(
            {"_id": oid, "workspace_id": workspace_id, "user_id": user_id}
        )

    async def add_exchange(
        self, *, workspace_id: str, user_id: str, text: str, engine: str
    ) -> dict[str, Any]:
        """The member's message plus an empty pending answer. Returns the answer."""
        base = {"workspace_id": workspace_id, "user_id": user_id, "engine": engine}
        question: dict[str, Any] = {
            **base,
            "role": "user",
            "text": text,
            "status": "done",
            "actions": [],
            "created_at": datetime.now(UTC),
        }
        asked = await self.db.assistant_messages.insert_one(question)
        answer: dict[str, Any] = {
            **base,
            "role": "assistant",
            "text": "",
            "status": "pending",
            "active": True,
            "question_id": asked.inserted_id,
            "actions": [],
            "created_at": datetime.now(UTC),
        }
        try:
            inserted = await self.db.assistant_messages.insert_one(answer)
        except DuplicateKeyError as exc:
            await self.db.assistant_messages.delete_one(
                {"_id": asked.inserted_id, "workspace_id": workspace_id}
            )
            raise ConflictError(BUSY) from exc
        answer["_id"] = inserted.inserted_id
        return answer

    async def claim(
        self, *, workspace_id: str, user_id: str, engine: str, message_id: str | None = None
    ) -> dict[str, Any] | None:
        query: dict[str, Any] = {
            "workspace_id": workspace_id,
            "user_id": user_id,
            "engine": engine,
            "status": "pending",
        }
        if message_id is not None:
            query["_id"] = to_object_id(message_id)
        return await self.db.assistant_messages.find_one_and_update(
            query,
            {"$set": {"status": "running", "claimed_at": datetime.now(UTC)}},
            return_document=ReturnDocument.AFTER,
        )

    async def set_progress(
        self, *, workspace_id: str, user_id: str, message_id: str, text: str
    ) -> bool:
        """False when the answer is no longer running (cancelled, cleared or expired)."""
        result = await self.db.assistant_messages.update_one(
            {
                "_id": to_object_id(message_id),
                "workspace_id": workspace_id,
                "user_id": user_id,
                "status": "running",
            },
            {"$set": {"text": text}},
        )
        return result.matched_count == 1

    async def finish(
        self,
        *,
        workspace_id: str,
        user_id: str,
        message_id: str,
        status: str,
        text: str = "",
        error: str | None = None,
        actions: list[dict[str, Any]] | None = None,
    ) -> bool:
        """False when the answer is no longer running (cancelled, cleared or expired)."""
        result = await self.db.assistant_messages.update_one(
            {
                "_id": to_object_id(message_id),
                "workspace_id": workspace_id,
                "user_id": user_id,
                "status": "running",
            },
            {
                "$set": {
                    "status": status,
                    "text": text,
                    "error": error,
                    "actions": actions or [],
                },
                "$unset": {"active": ""},
            },
        )
        return result.modified_count == 1

    async def fail_active(
        self,
        *,
        workspace_id: str,
        user_id: str,
        error: str,
        status: str | None = None,
        engine: str | None = None,
        before: datetime | None = None,
        before_field: str = "created_at",
    ) -> None:
        query: dict[str, Any] = {"workspace_id": workspace_id, "user_id": user_id, "active": True}
        if status:
            query["status"] = status
        if engine:
            query["engine"] = engine
        if before:
            query[before_field] = {"$lt": before}
        await self.db.assistant_messages.update_many(
            query, {"$set": {"status": "failed", "error": error}, "$unset": {"active": ""}}
        )

    async def has_running_connector_answer(self, *, workspace_id: str, user_id: str) -> bool:
        doc = await self.db.assistant_messages.find_one(
            {
                "workspace_id": workspace_id,
                "user_id": user_id,
                "engine": "connector",
                "status": "running",
            }
        )
        return doc is not None

    async def claim_action(
        self, *, workspace_id: str, user_id: str, message_id: str, action_id: str, status: str
    ) -> bool:
        """Moves a proposed action on, once: a double click can't run it twice."""
        result = await self.db.assistant_messages.update_one(
            {
                "_id": to_object_id(message_id),
                "workspace_id": workspace_id,
                "user_id": user_id,
                "actions": {"$elemMatch": {"id": action_id, "status": "proposed"}},
            },
            {"$set": {"actions.$.status": status}},
        )
        return result.modified_count == 1

    async def set_action_result(
        self,
        *,
        workspace_id: str,
        user_id: str,
        message_id: str,
        action_id: str,
        status: str,
        result: str,
    ) -> None:
        await self.db.assistant_messages.update_one(
            {
                "_id": to_object_id(message_id),
                "workspace_id": workspace_id,
                "user_id": user_id,
                "actions.id": action_id,
            },
            {"$set": {"actions.$.status": status, "actions.$.result": result}},
        )

    async def clear(self, *, workspace_id: str, user_id: str) -> None:
        await self.db.assistant_messages.delete_many(
            {"workspace_id": workspace_id, "user_id": user_id}
        )

    async def get_settings(self, *, workspace_id: str, user_id: str) -> dict[str, Any] | None:
        return await self.db.assistant_settings.find_one(
            {"workspace_id": workspace_id, "user_id": user_id}
        )

    async def save_settings(
        self, *, workspace_id: str, user_id: str, values: dict[str, Any]
    ) -> None:
        await self.db.assistant_settings.update_one(
            {"workspace_id": workspace_id, "user_id": user_id},
            {"$set": {**values, "updated_at": datetime.now(UTC)}},
            upsert=True,
        )

    async def remove_api_key(self, *, workspace_id: str, user_id: str) -> None:
        await self.db.assistant_settings.update_one(
            {"workspace_id": workspace_id, "user_id": user_id},
            {"$unset": {"api_key_encrypted": "", "api_key_hint": ""}},
        )

    async def delete_for_member(self, *, workspace_id: str, user_id: str) -> None:
        await self.clear(workspace_id=workspace_id, user_id=user_id)
        await self.db.assistant_settings.delete_many(
            {"workspace_id": workspace_id, "user_id": user_id}
        )

    async def delete_for_user(self, user_id: str) -> None:
        # workspace-scope-exempt: account deletion removes this person's own chats and
        # saved keys in every workspace.
        await self.db.assistant_messages.delete_many({"user_id": user_id})
        # workspace-scope-exempt: as above.
        await self.db.assistant_settings.delete_many({"user_id": user_id})
