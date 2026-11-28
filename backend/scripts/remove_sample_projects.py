"""Remove the example projects that workspaces were seeded with (docs/tdr/0246).

Run from backend: python -m scripts.remove_sample_projects [--apply] [--keep-files]

Dry-run by default: it reports what it would remove and changes nothing. Removal is
permanent, so take a backup first.

Only an untouched sample goes: flagged `is_sample` and still pointing at the sample
site. One that has since gained a comment or an uploaded file is reported and left
alone. For each removed sample this deletes its pages, comments, review link, stored
files and the activity entries about it. `--keep-files` leaves stored files in place,
for a database copy that shares its storage bucket with the original.

Samples seeded before `is_sample` existed need migrate_mark_sample_projects first.
"""

import argparse
import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.config import get_settings
from app.core.db import close_client, get_db
from app.modules.projects.deletion_repository import ProjectDeletionRepository
from app.modules.projects.repository import is_untouched_sample
from app.modules.storage.gc import run_object_gc
from app.modules.storage.r2_client import list_object_keys
from app.modules.storage.repository import ObjectGcRepository

# Everything the seed wrote was written within this long of the project itself.
_SEED_WINDOW = timedelta(minutes=1)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


async def _work_added(db: Any, project: dict[str, Any], page_ids: list[str]) -> str | None:
    """Why this sample is no longer just the seed, or None if it still is."""
    project_id = str(project["_id"])
    scope = {"workspace_id": project["workspace_id"]}
    if await db.project_assets.count_documents({**scope, "project_id": project_id}):
        return "has uploaded files"
    seeded_until = _aware(project["created_at"]) + _SEED_WINDOW
    added = await db.comments.count_documents(
        {
            **scope,
            "$or": [{"project_id": project_id}, {"page_id": {"$in": page_ids}}],
            "created_at": {"$gt": seeded_until},
        }
    )
    return f"has {added} comment(s) added later" if added else None


async def run(*, apply: bool, keep_files: bool) -> dict[str, Any]:
    db = get_db()
    repo = ProjectDeletionRepository(db)
    removed: list[dict[str, str]] = []
    skipped: list[dict[str, str]] = []
    try:
        async for project in db.projects.find({"is_sample": True}):
            if not is_untouched_sample(project):
                continue
            project_id, workspace_id = str(project["_id"]), project["workspace_id"]
            row = {"project_id": project_id, "workspace_id": workspace_id}
            graph = await repo.snapshot_graph(workspace_id, project_id)
            reason = await _work_added(db, project, graph.ids["pages"])
            if reason:
                skipped.append({**row, "reason": reason})
                continue
            removed.append(row)
            if not apply:
                continue
            if not keep_files:
                prefixes = [
                    f"{kind}/{workspace_id}/{project_id}/"
                    for kind in ("screenshots", "uploads", "assets", "renders", "previews")
                ] + [f"snapshots/{project_id}/"]
                keys = await list_object_keys(prefixes)
                if keys:
                    correlation_id = str(uuid.uuid4())
                    await ObjectGcRepository(db).prepare(
                        workspace_id=workspace_id,
                        project_id=project_id,
                        correlation_id=correlation_id,
                        keys=sorted(keys),
                    )
                    await run_object_gc(
                        db,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        correlation_id=correlation_id,
                    )
            await db.storage_objects.delete_many(
                {"workspace_id": workspace_id, "project_id": project_id}
            )
            await db.events.delete_many(
                {"workspace_id": workspace_id, "payload_json.project_id": project_id}
            )
            await repo.delete_graph(workspace_id, project_id)
    finally:
        await close_client()
    return {
        "database": get_settings().mongo_db_name,
        "mode": "apply" if apply else "dry-run",
        "removed" if apply else "would_remove": len(removed),
        "skipped": skipped,
        "projects": removed,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="remove the samples")
    parser.add_argument("--keep-files", action="store_true", help="leave stored files in place")
    args = parser.parse_args()
    report = asyncio.run(run(apply=args.apply, keep_files=args.keep_files))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
