from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from motor.motor_asyncio import AsyncIOMotorDatabase
from pymongo.errors import DuplicateKeyError

from app.core.actor_access import resolve_actor_project_access
from app.core.errors import ConflictError, NotFoundError, ValidationError
from app.core.events import append_event
from app.core.session import Actor, actor_identity
from app.modules.auth.repository import UserRepository
from app.modules.pages import events as page_events
from app.modules.pages.repository import PageRepository
from app.modules.pages.schemas import (
    PageApprovalOut,
    PageApprovalUpdate,
    PageBulkOut,
    PageOut,
    PageReorder,
    PageUpdate,
)
from app.modules.pages.url_normalize import normalize_url
from app.modules.projects.repository import ProjectRepository, transfer_in_progress


def _is_site_page(doc: dict[str, Any]) -> bool:
    """False for the hidden holder of a project's team tickets (dashboard
    repository's standalone_page, `backline://projects/{id}/tickets`). It is no
    page of the site: the canvas can't load it, it can't be picked for a new
    ticket, and renaming or reordering it means nothing. Its tickets are still
    listed through the comment endpoints, which read pages from the repository."""
    return doc.get("kind") != "standalone" and not str(doc.get("url_normalized", "")).startswith(
        "backline://"
    )


def _page_out(doc: dict[str, Any], *, comment_count: int = 0) -> PageOut:
    return PageOut(
        id=str(doc["_id"]),
        project_id=doc["project_id"],
        url_normalized=doc["url_normalized"],
        title=doc.get("title"),
        sort_order=doc.get("sort_order", 0),
        comment_count=comment_count,
        first_seen_at=doc["first_seen_at"],
        latest_revision_id=doc.get("latest_revision_id"),
    )


def _approval_out(doc: dict[str, Any]) -> PageApprovalOut:
    approval = doc.get("approval") or {}
    matches = bool(approval.get("revision_id")) and approval.get("revision_id") == doc.get(
        "latest_revision_id"
    )
    return PageApprovalOut(
        page_id=str(doc["_id"]),
        approved=bool(approval.get("approved")) and matches,
        stale=bool(approval.get("approved")) and not matches,
        latest_revision_id=doc.get("latest_revision_id"),
        approved_revision_id=approval.get("revision_id"),
        updated_at=approval.get("updated_at"),
        updated_by_name=approval.get("actor_name"),
    )


async def get_approval(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    workspace_id: str,
    page_id: str,
) -> PageApprovalOut:
    doc = await PageRepository(db).find_by_id(page_id)
    if doc is None or doc["workspace_id"] != workspace_id or not _is_site_page(doc):
        raise NotFoundError("Page not found.")
    return _approval_out(doc)


async def update_approval(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    workspace_id: str,
    page_id: str,
    actor_user_id: str,
    body: PageApprovalUpdate,
) -> PageApprovalOut:
    repo = PageRepository(db)
    doc = await repo.find_by_id(page_id)
    if doc is None or doc["workspace_id"] != workspace_id or not _is_site_page(doc):
        raise NotFoundError("Page not found.")
    project = await ProjectRepository(db).find_by_id(doc["project_id"])
    if project is None or project["workspace_id"] != workspace_id or project.get("archived_at"):
        raise NotFoundError("Active project not found.")
    if body.approved and not body.revision_id:
        raise ValidationError("Capture a page version through website review before approving it.")
    actor = await UserRepository(db).find_by_id(actor_user_id)
    updated = await repo.set_approval(
        workspace_id,
        page_id,
        body.revision_id,
        body.expected_updated_at,
        {
            "approved": body.approved,
            "revision_id": body.revision_id,
            "updated_at": datetime.now(UTC),
            "actor_id": actor_user_id,
            "actor_name": actor.get("name", "Team member") if actor else "Team member",
        },
    )
    if updated is None:
        raise ConflictError("The page version or approval changed. Refresh and review it again.")
    await append_event(
        db,
        workspace_id=workspace_id,
        type="page.approved" if body.approved else "page.approval_revoked",
        actor_type="member",
        actor_id=actor_user_id,
        payload={
            "project_id": doc["project_id"],
            "page_id": page_id,
            "revision_id": body.revision_id,
        },
    )
    return _approval_out(updated)


async def register_page(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    actor: Actor,
    project_id: str,
    url: str,
    title: str | None,
) -> PageOut:
    """Idempotent on url_normalized (09-Snapshot-Engine.md, 11-Database.md §11.7) - a
    guest revisiting an already-registered page is a no-op, not a duplicate."""
    workspace_id = await resolve_actor_project_access(db, actor, project_id)
    # Only real website pages are registered here. File projects' pages and the team
    # tickets holder are internal `backline://` pages the server creates itself; letting
    # a reviewer register one exposed it outside the file checks (TDR-0228).
    if not url.strip().lower().startswith(("http://", "https://")):
        raise ValidationError("Only http and https pages can be reviewed.")
    project = await ProjectRepository(db).find_in_workspace(workspace_id, project_id)
    if project is None or project.get("project_type", "website") != "website":
        raise ValidationError("Pages can only be added to website projects.")
    url_normalized = normalize_url(url)
    if not url_normalized.startswith(("http://", "https://")):
        raise ValidationError("Only http and https pages can be reviewed.")

    repo = PageRepository(db)
    existing = await repo.find_by_normalized_url(workspace_id, project_id, url_normalized)
    if existing is not None:
        return _page_out(existing)

    try:
        doc = await repo.create(
            project_id=project_id,
            workspace_id=workspace_id,
            url_normalized=url_normalized,
            title=title,
        )
    except DuplicateKeyError:
        # Concurrent registration of the same URL (realistic for a widget loading on a
        # busy page) races past the find_by_normalized_url check above - fall back to
        # the doc the other request just created, keeping this genuinely idempotent
        # instead of 500ing.
        existing = await repo.find_by_normalized_url(workspace_id, project_id, url_normalized)
        if existing is not None:
            return _page_out(existing)
        raise
    actor_type, actor_id = actor_identity(actor)
    await append_event(
        db,
        workspace_id=workspace_id,
        type=page_events.PAGE_REGISTERED,
        actor_type=actor_type,
        actor_id=actor_id,
        payload={"project_id": project_id, "url_normalized": url_normalized},
    )
    return _page_out(doc)


async def create_page(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    workspace_id: str,
    project_id: str,
    actor_user_id: str,
    url: str,
    title: str | None,
) -> PageOut:
    """Member-only page creation, separate from widget guest registration."""
    project = await ProjectRepository(db).find_by_id(project_id)
    if project is None or project["workspace_id"] != workspace_id:
        raise NotFoundError("Project not found.")
    if transfer_in_progress(project):
        raise ConflictError("This project is being moved to another workspace.")
    if project.get("project_type", "website") != "website":
        raise ValidationError("Dashboard pages can only be added to website projects.")
    url_normalized = normalize_url(url)
    repo = PageRepository(db)
    if await repo.find_by_normalized_url(workspace_id, project_id, url_normalized):
        raise ConflictError("That page is already registered for this project.")
    existing = await repo.list_for_project(workspace_id, project_id)
    try:
        doc = await repo.create(
            project_id=project_id,
            workspace_id=workspace_id,
            url_normalized=url_normalized,
            title=title.strip() if title and title.strip() else None,
            sort_order=len(existing),
        )
    except DuplicateKeyError as exc:
        raise ConflictError("That page is already registered for this project.") from exc
    await append_event(
        db,
        workspace_id=workspace_id,
        type=page_events.PAGE_CREATED,
        actor_type="member",
        actor_id=actor_user_id,
        payload={
            "page_id": str(doc["_id"]),
            "project_id": project_id,
            "url_normalized": url_normalized,
        },
    )
    return _page_out(doc)


def _bare_host(url: str) -> str:
    """Host and port, with apex and www counted as one site."""
    return urlsplit(url).netloc.lower().removeprefix("www.")


async def create_pages(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    workspace_id: str,
    project_id: str,
    actor_user_id: str,
    urls: list[str],
) -> PageBulkOut:
    """Adds several pages of the project's own website at once (TDR-0258). Pages it
    already has are skipped; an address on another site refuses the whole request."""
    project = await ProjectRepository(db).find_by_id(project_id)
    if project is None or project["workspace_id"] != workspace_id:
        raise NotFoundError("Project not found.")
    if transfer_in_progress(project):
        raise ConflictError("This project is being moved to another workspace.")
    if project.get("project_type", "website") != "website":
        raise ValidationError("Dashboard pages can only be added to website projects.")
    site = _bare_host(str(project.get("target_origin") or ""))
    addresses = [normalize_url(url.strip()) for url in urls]
    for address in addresses:
        if not address.startswith(("http://", "https://")) or _bare_host(address) != site:
            raise ValidationError("Every page must be on this project's website.")
    repo = PageRepository(db)
    existing = await repo.list_for_project(workspace_id, project_id)
    known = {doc["url_normalized"] for doc in existing}
    added: list[PageOut] = []
    for address in addresses:
        if address in known:
            continue
        known.add(address)
        try:
            doc = await repo.create(
                project_id=project_id,
                workspace_id=workspace_id,
                url_normalized=address,
                title=None,
                sort_order=len(existing) + len(added),
            )
        except DuplicateKeyError:
            continue
        await append_event(
            db,
            workspace_id=workspace_id,
            type=page_events.PAGE_CREATED,
            actor_type="member",
            actor_id=actor_user_id,
            payload={
                "page_id": str(doc["_id"]),
                "project_id": project_id,
                "url_normalized": address,
            },
        )
        added.append(_page_out(doc))
    return PageBulkOut(added=added, skipped=len(urls) - len(added))


async def list_pages(
    db: AsyncIOMotorDatabase[dict[str, Any]], *, project_id: str, workspace_id: str
) -> list[PageOut]:
    project = await ProjectRepository(db).find_by_id(project_id)
    if project is None or project["workspace_id"] != workspace_id:
        raise NotFoundError("Project not found.")

    docs = [
        doc
        for doc in await PageRepository(db).list_for_project(workspace_id, project_id)
        if _is_site_page(doc)
    ]
    # Sort by sort_order ascending, then first_seen_at descending
    docs.sort(key=lambda x: (x.get("sort_order", 0), -x["first_seen_at"].timestamp()))
    counts = await PageRepository(db).comment_counts(
        workspace_id, [str(doc["_id"]) for doc in docs]
    )
    return [_page_out(doc, comment_count=counts.get(str(doc["_id"]), 0)) for doc in docs]


async def update_page(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    workspace_id: str,
    page_id: str,
    changes: PageUpdate,
    actor_user_id: str,
) -> PageOut:
    """Member-only dashboard page management (M-01: was previously reachable by any
    actor including guests via resolve_actor_project_access - rename/reorder is a
    project-management action with no guest row in the permission matrix).

    M-08: `changes` was an untyped `dict[str, Any]` handed straight to the
    repository's $set - the router already built a typed PageUpdate and immediately
    threw the type away with `.model_dump()` before calling this. Taking the typed
    model here instead means this service function is the one place that decides
    which fields are mass-assignable (via `.model_dump(exclude_unset=True)`), not
    whatever dict a future caller happens to construct."""
    repo = PageRepository(db)
    existing = await repo.find_by_id(page_id)
    if not existing or existing["workspace_id"] != workspace_id or not _is_site_page(existing):
        raise NotFoundError("Page not found.")

    patch = changes.model_dump(exclude_unset=True)
    if not patch:
        return _page_out(existing)
    await repo.update(workspace_id, page_id, patch)

    await append_event(
        db,
        workspace_id=workspace_id,
        type=page_events.PAGE_UPDATED,
        actor_type="member",
        actor_id=actor_user_id,
        payload={
            "page_id": page_id,
            "project_id": existing["project_id"],
            "changes": patch,
        },
    )

    updated = await repo.find_by_id(page_id)
    assert updated is not None
    return _page_out(updated)


async def reorder_pages(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    workspace_id: str,
    project_id: str,
    actor_user_id: str,
    body: PageReorder,
) -> list[PageOut]:
    project = await ProjectRepository(db).find_by_id(project_id)
    if project is None or project["workspace_id"] != workspace_id:
        raise NotFoundError("Project not found.")
    docs = await PageRepository(db).list_for_project(workspace_id, project_id)
    existing_ids = {str(doc["_id"]) for doc in docs if _is_site_page(doc)}
    requested_ids = body.page_ids
    if len(requested_ids) != len(set(requested_ids)) or set(requested_ids) != existing_ids:
        raise ValidationError("Page order must include every project page exactly once.")
    await PageRepository(db).reorder(workspace_id, project_id, requested_ids)
    await append_event(
        db,
        workspace_id=workspace_id,
        type=page_events.PAGES_REORDERED,
        actor_type="member",
        actor_id=actor_user_id,
        payload={"project_id": project_id, "page_ids": requested_ids},
    )
    return await list_pages(db, project_id=project_id, workspace_id=workspace_id)


async def delete_page(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    workspace_id: str,
    page_id: str,
    actor_user_id: str,
) -> None:
    """Delete only an empty page; referenced pages require project-level retention."""
    repo = PageRepository(db)
    existing = await repo.find_by_id(page_id)
    if not existing or existing["workspace_id"] != workspace_id:
        raise NotFoundError("Page not found.")

    # The reference-count check (spanning comments/revisions/revision_diffs/
    # project_assets) and the delete itself must be atomic against a concurrent
    # comment/snapshot/asset creation for this same page landing in between them - two
    # reviewers with the same page open, one deleting it as "empty" while the other
    # comments on it at the same moment, would otherwise orphan that comment (pointing
    # at a page that no longer exists, which several comment-service code paths then
    # crash on with an AssertionError). A transaction is the only way to make a check
    # spanning four other collections and this delete indivisible - re-verifying the
    # counts a second time immediately before delete() would still leave a real gap,
    # since the four count_documents calls themselves aren't atomic with each other.
    counts_holder: dict[str, int] = {}

    async def _check_and_delete(session: Any) -> bool:
        counts = await repo.reference_counts(workspace_id, page_id, session=session)
        if any(counts.values()):
            counts_holder.update(counts)
            return False
        await repo.delete(workspace_id, page_id, session=session)
        return True

    async with await db.client.start_session() as session:
        deleted: bool = await session.with_transaction(_check_and_delete)

    if not deleted:
        raise ConflictError(
            "This page has review history and cannot be deleted. Archive or hard-delete "
            "the project through the retention workflow instead.",
            details={"references": counts_holder},
        )
    await append_event(
        db,
        workspace_id=workspace_id,
        type=page_events.PAGE_DELETED,
        actor_type="member",
        actor_id=actor_user_id,
        payload={
            "page_id": page_id,
            "project_id": existing["project_id"],
            "url_normalized": existing["url_normalized"],
        },
    )
