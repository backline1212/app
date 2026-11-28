import asyncio
import contextlib
import logging
import re
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

import sentry_sdk
from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.responses import Response as StarletteResponse
from starlette.types import Scope

from app.core.arq_pool import close_arq_pool
from app.core.auth_origin import AuthOriginMiddleware
from app.core.body_limit import RequestBodyLimitMiddleware
from app.core.compression import SelectiveGZipMiddleware
from app.core.config import get_settings
from app.core.db import close_client, get_client, get_db
from app.core.errors import register_exception_handlers
from app.core.health_schema import HealthOut, WorkerHealthOut
from app.core.indexes import ensure_indexes
from app.core.log_redaction import install as install_log_redaction
from app.core.redis_client import close_redis, get_redis
from app.core.release_identity import deployment_id, release_sha
from app.core.security_headers import ApiSecurityHeadersMiddleware
from app.core.snapshot_body_limit import SnapshotBodyLimitMiddleware
from app.core.worker_heartbeat import read_worker_heartbeat
from app.modules.ai.router import router as ai_router
from app.modules.assets.router import router as assets_router
from app.modules.assistant.router import router as assistant_router
from app.modules.auth.router import router as auth_router
from app.modules.billing.router import router as billing_router
from app.modules.branding.router import router as branding_router
from app.modules.browser_render.router import router as browser_render_router
from app.modules.clients.router import router as clients_router
from app.modules.cloud_login.router import router as cloud_login_router
from app.modules.comments.router import router as comments_router
from app.modules.dashboard.router import router as dashboard_router
from app.modules.deploy_sync.router import router as deploy_sync_router
from app.modules.extension_tokens.router import router as extension_tokens_router
from app.modules.integrations.router import router as integrations_router
from app.modules.mcp.router import router as mcp_router
from app.modules.mcp.server import McpPathMiddleware
from app.modules.mcp.server import mcp as mcp_server
from app.modules.notifications.router import router as notifications_router
from app.modules.pages.router import router as pages_router
from app.modules.projects.router import router as projects_router
from app.modules.proxy.fallback_router import router as proxy_fallback_router
from app.modules.proxy.preview_middleware import PreviewHostMiddleware
from app.modules.proxy.router import router as proxy_router
from app.modules.proxy.service import close_shared_transport as close_proxy_transport
from app.modules.realtime import pubsub
from app.modules.realtime.pubsub import run_subscriber
from app.modules.realtime.router import router as realtime_router
from app.modules.session_sync.router import router as session_sync_router
from app.modules.share_links.router import router as share_links_router
from app.modules.snapshot_engine.router import router as snapshots_router
from app.modules.storage.r2_client import ensure_bucket_exists
from app.modules.storage.router import router as storage_router
from app.modules.workspaces.router import router as workspaces_router

WIDGET_DIST_DIR = Path(__file__).resolve().parents[2] / "apps" / "widget" / "dist"
EXTENSION_DIST_DIR = Path(__file__).resolve().parents[2] / "apps" / "extension" / "dist"

# streamable_http_app() lazily creates the FastMCP session manager (raises if accessed
# before this call) - built once here so both the mount below and the lifespan's
# session_manager.run() reference the same instance.
mcp_asgi_app = mcp_server.streamable_http_app()
startup_logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # Timed so a slow or failed start (e.g. a deploy whose health check gives up) shows
    # which step it was in the platform's logs. uvicorn.error is uvicorn's own INFO
    # logger, so the line appears next to "Application startup complete".
    started = time.monotonic()
    await ensure_indexes(get_db())
    indexed = time.monotonic()
    await ensure_bucket_exists()
    startup_logger.info(
        "Startup: indexes %.1fs, storage %.1fs", indexed - started, time.monotonic() - indexed
    )
    subscriber_task = asyncio.create_task(run_subscriber())
    # FastMCP's own session manager background task - mounting its Starlette app
    # below does not automatically run its lifespan, so it has to be entered here
    # (the SDK's own documented pattern for "mounting a FastMCP server inside an
    # existing FastAPI app").
    async with mcp_server.session_manager.run():
        yield
    subscriber_task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await subscriber_task
    await close_client()
    await close_redis()
    await close_arq_pool()
    await close_proxy_transport()


settings = get_settings()

# Milestone 12 (docs/tdr/0011): a no-op with no DSN configured (no real Sentry project
# exists for this build), same pattern as every other credential-gated integration -
# calling sentry_sdk.capture_*/init still works with an empty DSN, it just discards.
# Health checks and the dashboards' polling reads are most requests and say little
# about performance; tracing them would spend the Sentry quota (TDR-0200).
_UNTRACED_PATHS = re.compile(r"^/health|/version$|/comments$|/pages$|/activity$|/ws$")


def _traces_sampler(context: dict[str, Any]) -> float:
    scope = context.get("asgi_scope") or {}
    path = scope.get("path", "") if isinstance(scope, dict) else ""
    method = scope.get("method", "GET") if isinstance(scope, dict) else "GET"
    if method == "GET" and _UNTRACED_PATHS.search(path):
        return 0.0
    return 0.1


if settings.sentry_dsn:
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.environment,
        traces_sampler=_traces_sampler,
    )

# Access-log lines must never carry the realtime socket's ?token= (log_redaction.py).
install_log_redaction()

app = FastAPI(title="Backline API", version="0.1.0", lifespan=lifespan)
app.add_middleware(SnapshotBodyLimitMiddleware)
app.add_middleware(RequestBodyLimitMiddleware)
app.add_middleware(ApiSecurityHeadersMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_allow_origins,
    # The Review SDK (07-Review-SDK.md) runs on arbitrary third-party sites, so its API
    # calls (guest-sessions, review resolve, pages, snapshots, uploads) must be allowed
    # from any origin - allow_origin_regex reflects the actual request Origin, which is
    # what lets "any origin" coexist with allow_credentials=True (a literal "*" cannot).
    # Cookie-bearing auth paths additionally enforce the dashboard origin allowlist
    # in AuthOriginMiddleware; arbitrary origins are only for header-authenticated guests.
    allow_origin_regex=".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

register_exception_handlers(app)

app.add_middleware(AuthOriginMiddleware)
app.add_middleware(McpPathMiddleware)
# Added last so it runs first: a preview-origin request is re-addressed to the proxy
# before any other middleware or route sees its path.
app.add_middleware(PreviewHostMiddleware)
# Outermost: compresses API JSON and the widget script on the way out (TDR-0167).
app.add_middleware(SelectiveGZipMiddleware)
app.include_router(auth_router, prefix="/api/v1")
app.include_router(workspaces_router, prefix="/api/v1")
app.include_router(projects_router, prefix="/api/v1")
app.include_router(clients_router, prefix="/api/v1")
app.include_router(dashboard_router, prefix="/api/v1")
app.include_router(deploy_sync_router, prefix="/api/v1")
app.include_router(assets_router, prefix="/api/v1")
app.include_router(share_links_router, prefix="/api/v1")
app.include_router(pages_router, prefix="/api/v1")
app.include_router(snapshots_router, prefix="/api/v1")
app.include_router(storage_router, prefix="/api/v1")
app.include_router(comments_router, prefix="/api/v1")
app.include_router(browser_render_router, prefix="/api/v1")
app.include_router(ai_router)
app.include_router(integrations_router, prefix="/api/v1")
app.include_router(mcp_router, prefix="/api/v1")
app.include_router(assistant_router, prefix="/api/v1")
app.include_router(extension_tokens_router, prefix="/api/v1")
app.include_router(billing_router, prefix="/api/v1")
app.include_router(branding_router, prefix="/api/v1")
app.include_router(notifications_router, prefix="/api/v1")
app.include_router(session_sync_router, prefix="/api/v1")
app.include_router(cloud_login_router, prefix="/api/v1")
# Deliberately not under /api/v1 - 12-API-WebSocket.md §12.6 specifies the connection URL
# as `wss://api.backline.app/ws?...`, not `/api/v1/ws`.
app.include_router(realtime_router)
# Also not under /api/v1 - these are raw content routes (a browser navigates to them
# directly, or loads them as a <script src>), not JSON API calls
# (03-System-Architecture.md §3.3, Milestone 9).
app.include_router(proxy_router)
# The Backline-hosted MCP server (modules/mcp/server.py) - a user's own agent tooling
# (Claude Code, Cursor, ...) points its MCP client config at this URL with a personal
# access token (modules/mcp/router.py) in the Authorization header.
app.mount("/mcp", mcp_asgi_app)


class _WidgetFiles(StaticFiles):
    """The SDK tag runs on clients' live sites, so every visitor loads it: browsers and
    CDNs may keep it 5 minutes (a day while revalidating), so a release reaches sites
    within minutes without each page view hitting the API (TDR-0200)."""

    async def get_response(self, path: str, scope: Scope) -> StarletteResponse:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=86400"
        return response


if WIDGET_DIST_DIR.exists():
    app.mount("/widget", _WidgetFiles(directory=WIDGET_DIST_DIR), name="widget")
# Serves the built browser extension for direct download (Settings > Browser Extension)
# ahead of a Chrome Web Store listing existing - same "raw content, browser navigates
# to it directly" reasoning as the widget mount above, just a .zip instead of a .js file.
if EXTENSION_DIST_DIR.exists():
    app.mount("/extension", StaticFiles(directory=EXTENSION_DIST_DIR), name="extension")


@app.get("/health", response_model=HealthOut)
async def health(response: Response) -> HealthOut:
    # Each check is bounded so a blackholed dependency gives a fast 503, not a hang.
    mongo_ok: Literal["ok", "unreachable"] = "ok"
    try:
        async with asyncio.timeout(3):
            await get_client().admin.command("ping")
    except Exception:
        mongo_ok = "unreachable"

    redis_ok: Literal["ok", "unreachable"] = "ok"
    worker = WorkerHealthOut(
        status="unknown", release_sha=None, deployment_id=None, reported_at=None
    )
    try:
        async with asyncio.timeout(3):
            redis = get_redis()
            await redis.ping()
            worker = await read_worker_heartbeat(redis)
    except Exception:
        redis_ok = "unreachable"
    realtime: Literal["ok", "reconnecting"] = (
        "ok" if pubsub.subscriber_connected else "reconnecting"
    )

    # DEPLOYMENT.md tells operators to point an external uptime monitor at this
    # endpoint - a monitor that (as most do, e.g. UptimeRobot's default HTTP check)
    # only looks at the status code, never the JSON body, would never notice a real
    # Mongo/Redis outage if this always returned 200. A degraded dependency must
    # surface as a non-2xx response, not just a body field nothing is reading.
    degraded = mongo_ok != "ok" or redis_ok != "ok" or realtime != "ok"
    response.status_code = 503 if degraded else 200
    response.headers["Cache-Control"] = "no-store"
    return HealthOut(
        status="degraded" if degraded else "ok",
        mongo=mongo_ok,
        redis=redis_ok,
        realtime=realtime,
        release_sha=release_sha(),
        deployment_id=deployment_id(),
        worker=worker,
    )


@app.get("/health/worker", response_model=WorkerHealthOut)
async def worker_health(response: Response) -> WorkerHealthOut:
    """For an uptime monitor: 503 when the worker hasn't reported in the last 95 s, so a
    stopped worker (no emails, digests or sweeps) pages someone. /health stays about the
    API itself, which Railway's deploy health check uses."""
    worker = WorkerHealthOut(
        status="unknown", release_sha=None, deployment_id=None, reported_at=None
    )
    try:
        async with asyncio.timeout(3):
            worker = await read_worker_heartbeat(get_redis())
    except Exception:
        pass
    response.status_code = 200 if worker.status == "recent" else 503
    response.headers["Cache-Control"] = "no-store"
    return worker


# Registered last, deliberately: a true catch-all (`/{full_path:path}`) would swallow
# every other route's requests if it came first - this only ever gets to run for a
# request nothing above it matched (app/modules/proxy/fallback_router.py).
app.include_router(proxy_fallback_router)
