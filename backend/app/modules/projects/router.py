from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse

from app.core.db import get_db
from app.core.errors import ValidationError
from app.core.permissions import require_permission, require_project_permission
from app.core.rate_limit import check_rate_limit
from app.core.redis_client import get_redis
from app.core.session import Session, require_workspace_context, require_workspace_match
from app.modules.projects import deletion_service, transfer_service
from app.modules.projects import service as project_service
from app.modules.projects.schemas import (
    PageDiscoveryIn,
    PageDiscoveryOut,
    PreviewImageIn,
    PreviewImageOut,
    ProjectAccessDetailOut,
    ProjectAccessUpdate,
    ProjectCreate,
    ProjectHardDeleteConfirm,
    ProjectHardDeletePreviewOut,
    ProjectHardDeleteResult,
    ProjectMemberRoleUpdate,
    ProjectOut,
    ProjectResolve,
    ProjectSettingsOut,
    ProjectSettingsUpdate,
    ProjectTransfer,
    ProjectTransferOut,
    ProjectTransferPreview,
    ProjectUpdate,
    UrlCheckIn,
    UrlCheckOut,
)

router = APIRouter(tags=["projects"])


@router.get("/workspaces/{workspace_id}/projects", response_model=list[ProjectOut])
async def list_projects(
    workspace_id: str,
    include_archived: bool = False,
    session: Session = Depends(require_permission("project:view")),
) -> list[ProjectOut]:
    """Only the projects the caller can open (TDR-0056): a member never sees a private
    project they aren't on."""
    require_workspace_match(session, workspace_id)
    return await project_service.list_projects(
        get_db(), workspace_id, include_archived=include_archived, viewer=session
    )


@router.post("/workspaces/{workspace_id}/projects", response_model=ProjectOut, status_code=201)
async def create_project(
    workspace_id: str,
    body: ProjectCreate,
    session: Session = Depends(require_permission("project:manage")),
) -> ProjectOut:
    require_workspace_match(session, workspace_id)
    return await project_service.create_project(
        get_db(),
        workspace_id=workspace_id,
        actor_user_id=session.user_id,
        name=body.name,
        target_origin=body.target_origin,
        project_type=body.project_type,
        variant=body.variant,
        environment=body.environment,
        client_id=body.client_id,
        new_client=body.new_client,
        client_request_id=body.client_request_id,
        hero_url=body.hero_url,
        visibility=body.visibility,
        default_role=body.default_role,
        members=body.members,
        viewer=session,
        client_review_mode=body.client_review_mode,
    )


@router.post("/workspaces/{workspace_id}/projects/check-url", response_model=UrlCheckOut)
async def check_project_url(
    workspace_id: str,
    body: UrlCheckIn,
    session: Session = Depends(require_permission("project:manage")),
) -> UrlCheckOut:
    """Checks a review URL before a website project is saved (TDR-0206)."""
    require_workspace_match(session, workspace_id)
    await check_rate_limit(
        get_redis(), key=f"rate-limit:url-check:{session.user_id}", limit=20, window_seconds=60
    )
    from app.modules.projects.url_check import check_review_url

    try:
        result = await check_review_url(body.url)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    return UrlCheckOut(
        url=result.url,
        status=result.status,
        http_status=result.http_status,
        message=result.message,
    )


@router.post("/workspaces/{workspace_id}/projects/discover-pages", response_model=PageDiscoveryOut)
async def discover_project_pages(
    workspace_id: str,
    body: PageDiscoveryIn,
    session: Session = Depends(require_permission("project:manage")),
) -> PageDiscoveryOut:
    """Lists a website's pages so some can be added to a project (TDR-0258)."""
    require_workspace_match(session, workspace_id)
    await check_rate_limit(
        get_redis(), key=f"rate-limit:page-discovery:{session.user_id}", limit=10, window_seconds=60
    )
    from app.modules.projects.page_finder import find_pages

    try:
        found = await find_pages(body.url)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    return PageDiscoveryOut(
        url=found.url, pages=found.pages, total=found.total, partial=found.partial
    )


@router.post(
    "/workspaces/{workspace_id}/projects/resolve", response_model=ProjectOut, status_code=200
)
async def resolve_project(
    workspace_id: str,
    body: ProjectResolve,
    session: Session = Depends(require_permission("project:manage")),
) -> ProjectOut:
    """Browser-extension "auto-detect current site" flow: finds the existing website
    project for this origin, or creates one - so the extension never has to already
    know whether a project exists before it can register a page/comment against it."""
    require_workspace_match(session, workspace_id)
    return await project_service.find_or_create_project_for_origin(
        get_db(),
        workspace_id=workspace_id,
        actor_user_id=session.user_id,
        target_origin=body.target_origin,
        name=body.name,
        viewer=session,
    )


@router.get("/projects/{project_id}", response_model=ProjectOut)
async def get_project(
    project_id: str,
    session: Session = Depends(require_project_permission("project:view")),
) -> ProjectOut:
    return await project_service.get_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        viewer=session,
        with_preview=True,
    )


@router.patch("/projects/{project_id}", response_model=ProjectOut)
async def update_project(
    project_id: str,
    body: ProjectUpdate,
    session: Session = Depends(require_project_permission("project:update")),
) -> ProjectOut:
    return await project_service.update_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
        name=body.name,
        target_origin=body.target_origin,
        changes=body,
        viewer=session,
    )


@router.delete("/projects/{project_id}", status_code=204)
async def archive_project(
    project_id: str,
    session: Session = Depends(require_project_permission("project:update")),
) -> None:
    await project_service.archive_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
    )


@router.post("/projects/{project_id}/restore", response_model=ProjectOut)
async def restore_project(
    project_id: str,
    session: Session = Depends(require_project_permission("project:update")),
) -> ProjectOut:
    return await project_service.restore_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
        viewer=session,
    )


@router.patch("/projects/{project_id}/settings", response_model=ProjectSettingsOut)
async def update_project_settings(
    project_id: str,
    body: ProjectSettingsUpdate,
    session: Session = Depends(require_project_permission("project:update")),
) -> ProjectSettingsOut:
    """FD-AUD-018: persist the five review-settings flags for a project."""
    return await project_service.update_project_settings(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
        settings=body,
    )


@router.post("/projects/{project_id}/preview", response_model=ProjectOut, status_code=202)
async def refresh_project_preview(
    project_id: str,
    session: Session = Depends(require_project_permission("page:manage")),
) -> ProjectOut:
    """Retake the card's screenshot of the site now, e.g. after a redesign ships
    (TDR-0058). Returns the project with `preview_status` "queued"; one capture at a
    time per project. Editors may, like managing the project's pages: it changes
    nothing but the picture on the card."""
    return await project_service.refresh_project_preview(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        viewer=session,
    )


@router.put("/projects/{project_id}/preview/image", response_model=PreviewImageOut)
async def offer_project_preview_image(
    project_id: str,
    body: PreviewImageIn,
    session: Session = Depends(require_project_permission("comment:create")),
) -> PreviewImageOut:
    """A screenshot of the site's start page from a member's own browser (the Backline
    extension), used as the card picture when the card has no real screenshot yet -
    sites that block Backline's servers still get one (TDR-0197). `used` says whether
    it was kept."""
    return await project_service.offer_preview_image(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        data_url=body.data_url,
        asset_id=body.asset_id,
    )


@router.post("/projects/{project_id}/duplicate", response_model=ProjectOut, status_code=201)
async def duplicate_project(
    project_id: str,
    session: Session = Depends(require_project_permission("project:duplicate")),
) -> ProjectOut:
    return await project_service.duplicate_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
        viewer=session,
    )


@router.get("/projects/{project_id}/access", response_model=ProjectAccessDetailOut)
async def get_project_access(
    project_id: str,
    session: Session = Depends(require_project_permission("project:view")),
) -> ProjectAccessDetailOut:
    """Who can open this project and with what role (TDR-0056)."""
    return await project_service.get_project_access(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        viewer=session,
    )


@router.patch("/projects/{project_id}/access", response_model=ProjectAccessDetailOut)
async def update_project_access(
    project_id: str,
    body: ProjectAccessUpdate,
    session: Session = Depends(require_project_permission("project:manage_access")),
) -> ProjectAccessDetailOut:
    return await project_service.update_project_access(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor=session,
        visibility=body.visibility,
        default_role=body.default_role,
    )


@router.put(
    "/projects/{project_id}/access/members/{user_id}", response_model=ProjectAccessDetailOut
)
async def set_project_member_role(
    project_id: str,
    user_id: str,
    body: ProjectMemberRoleUpdate,
    session: Session = Depends(require_project_permission("project:manage_access")),
) -> ProjectAccessDetailOut:
    return await project_service.set_project_member_role(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor=session,
        user_id=user_id,
        role=body.role,
    )


@router.delete("/projects/{project_id}/access/members/{user_id}", status_code=204)
async def remove_project_member(
    project_id: str,
    user_id: str,
    # Viewing is enough to take yourself off a project; the service requires a
    # manager to remove anyone else.
    session: Session = Depends(require_project_permission("project:view")),
) -> None:
    await project_service.remove_project_member(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor=session,
        user_id=user_id,
    )


@router.post(
    "/projects/{project_id}/hard-delete/preview",
    response_model=ProjectHardDeletePreviewOut,
)
async def preview_hard_delete_project(
    project_id: str,
    session: Session = Depends(require_permission("project:hard_delete")),
) -> ProjectHardDeletePreviewOut:
    return await deletion_service.preview_hard_delete(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
    )


@router.post(
    "/projects/{project_id}/hard-delete/confirm",
    response_model=ProjectHardDeleteResult,
)
async def confirm_hard_delete_project(
    project_id: str,
    body: ProjectHardDeleteConfirm,
    session: Session = Depends(require_permission("project:hard_delete")),
) -> ProjectHardDeleteResult:
    return await deletion_service.confirm_hard_delete(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor_user_id=session.user_id,
        confirmation=body,
    )


@router.get("/projects/{project_id}/transfer-preview", response_model=ProjectTransferPreview)
async def preview_project_transfer(
    project_id: str,
    target_workspace_id: str = Query(min_length=1, max_length=64),
    session: Session = Depends(require_permission("project:transfer")),
) -> ProjectTransferPreview:
    """What moving this project to that workspace would carry (TDR-0245)."""
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:project-transfer-preview:{session.user_id}",
        limit=60,
        window_seconds=60,
    )
    return await transfer_service.preview_transfer(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor=session,
        target_id=target_workspace_id,
    )


@router.post("/projects/{project_id}/transfer", response_model=ProjectTransferOut)
async def transfer_project(
    project_id: str,
    body: ProjectTransfer,
    session: Session = Depends(require_permission("project:transfer")),
) -> ProjectTransferOut:
    """Moves a project, archived or not, to another workspace (TDR-0243)."""
    await check_rate_limit(
        get_redis(),
        key=f"rate-limit:project-transfer:{session.user_id}",
        limit=10,
        window_seconds=60,
    )
    return await transfer_service.transfer_project(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
        actor=session,
        request=body,
    )


@router.get("/projects/{project_id}/export")
async def export_project(
    project_id: str,
    session: Session = Depends(require_project_permission("project:export")),
) -> PlainTextResponse:
    csv_content = await project_service.export_project_comments(
        get_db(),
        project_id=project_id,
        workspace_id=require_workspace_context(session),
    )
    return PlainTextResponse(
        content=csv_content,
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="project_{project_id}_comments.csv"'
        },
    )
