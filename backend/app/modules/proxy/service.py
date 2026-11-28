import asyncio
import http.cookiejar
import json
import zlib
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import format_datetime
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from typing import Any
from urllib.parse import unquote_plus, urlsplit, urlunsplit

import httpx
from motor.motor_asyncio import AsyncIOMotorDatabase

from app.core.actor_access import ARCHIVED_REVIEW_MESSAGE
from app.core.config import get_settings
from app.core.errors import ConflictError, ExternalServiceError, NotFoundError
from app.core.review_url import review_origin
from app.core.ssrf_guard import MAX_REDIRECTS, assert_safe_to_fetch, guarded_transport
from app.modules.projects.repository import ProjectRepository
from app.modules.proxy.interceptor import build_interceptor_script
from app.modules.proxy.preview_host import preview_cookies_can_be_secure
from app.modules.proxy.rewriter import rewrite_html
from app.modules.share_links.repository import ShareLinkRepository

# Still not forwarding upstream *response* headers wholesale (CSP/X-Frame-Options would
# block the very page Backline is now serving) - the router builds a fresh Response from
# status/content_type/body. Set-Cookie is the one exception, and it's rewritten rather
# than copied: see _session_cookie_headers below. docs/tdr/0026 covers why the proxy
# carries a session at all now.

# A review proxy needs to carry a login form, not act as a general upload relay.
MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024
MAX_PROXY_RESPONSE_BYTES = 16 * 1024 * 1024

_WIDGET_SDK_PATH = Path(__file__).resolve().parents[4] / "apps" / "widget" / "dist" / "sdk.js"

# Request headers the reviewed site's own scripts set that its server needs to see - a
# bearer token a login handed back, a CSRF token, content negotiation, and the
# validators/range that let the browser reuse what it already has. Everything else
# (Host, Cookie, the reviewer's forwarding IPs, Backline's own headers) stays behind.
_FORWARDED_REQUEST_HEADERS = frozenset(
    {
        "accept",
        "accept-language",
        "authorization",
        "if-match",
        "if-modified-since",
        "if-none-match",
        "if-range",
        "range",
        # Client hints a real browser pairs with its User-Agent; a UA that claims Chrome
        # without them is one of the cheapest bot signals a WAF checks (docs/tdr/0040).
        "sec-ch-ua",
        "sec-ch-ua-mobile",
        "sec-ch-ua-platform",
        "upgrade-insecure-requests",
    }
)
_BLOCKED_CUSTOM_HEADER_PREFIXES = ("x-forwarded-", "x-real-ip", "x-backline")
_GUEST_HANDOFF_PARAMS = frozenset({"backline_guest", "backline_name", "backline_handoff"})

# Upstream response headers worth keeping on non-HTML: caching validators so a reload
# doesn't refetch every script and image through the proxy, plus what media seeking
# needs. HTML is rewritten, so its validators would describe a different body.
_PASSTHROUGH_RESPONSE_HEADERS = (
    "cache-control",
    "etag",
    "last-modified",
    "expires",
    "accept-ranges",
    "content-range",
    "content-disposition",
)


@dataclass(frozen=True)
class ProxiedResponse:
    status_code: int
    content_type: str
    body: bytes
    # Ready-made Set-Cookie header values (already namespaced and path-scoped).
    set_cookies: tuple[str, ...] = ()
    # Set instead of a body when the reviewer's browser should do the next hop itself,
    # so the frame's URL keeps matching the page it's showing.
    location: str | None = None
    extra_headers: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class ProxyRequest:
    """The parts of the reviewer's own request that may need to reach the target site.
    Defaults reproduce the original GET-only behavior exactly."""

    method: str = "GET"
    body: bytes = b""
    cookie_header: str = ""
    content_type: str | None = None
    referer: str | None = None
    headers: Mapping[str, str] = field(default_factory=dict)
    # Served from the link's own preview origin (docs/tdr/0040) rather than the legacy
    # `/proxy/{token}/` path on the API origin.
    preview_host: bool = False


# One connection pool for every proxied request instead of a fresh TCP+TLS handshake to
# the reviewed site for each script, stylesheet and image - by far the largest cost of
# a page load through the proxy. Each request still gets its own AsyncClient (and so its
# own cookie jar - one reviewer's session never leaks into another's); only the
# transport underneath is shared. Keyed to the running loop because pooled connections
# belong to the loop that opened them. `retries` only re-attempts a failed *connect*,
# which never reached the site, so it's safe for every method.
_transport: httpx.AsyncHTTPTransport | None = None
_transport_loop: asyncio.AbstractEventLoop | None = None


class _SharedTransportView(httpx.AsyncBaseTransport):
    """A per-request client view whose close does not close the shared connection pool."""

    def __init__(self, transport: httpx.AsyncHTTPTransport) -> None:
        self._transport = transport

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        return await self._transport.handle_async_request(request)


def _shared_transport() -> httpx.AsyncHTTPTransport:
    global _transport, _transport_loop
    loop = asyncio.get_running_loop()
    if _transport is None or _transport_loop is not loop:
        # Connect-time address check (ssrf_guard.GuardedNetworkBackend): a host that
        # re-resolves to an internal address after assert_safe_to_fetch is refused.
        _transport = guarded_transport(
            retries=1,
            limits=httpx.Limits(
                max_connections=200, max_keepalive_connections=50, keepalive_expiry=30.0
            ),
        )
        _transport_loop = loop
    return _transport


def _shared_transport_view() -> _SharedTransportView:
    return _SharedTransportView(_shared_transport())


async def close_shared_transport() -> None:
    global _transport, _transport_loop
    if _transport is not None:
        await _transport.aclose()
    _transport = None
    _transport_loop = None


async def _bounded_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    content: bytes | None = None,
) -> httpx.Response:
    """Bound wire and decoded bytes before allocation, including gzip/deflate.
    The proxy buffers rewritable responses; live streams belong in native review."""
    upstream: httpx.Response | None = None
    try:
        async with asyncio.timeout(30):
            request = client.build_request(
                method,
                url,
                content=content,
                headers={"accept-encoding": "identity"},
            )
            upstream = await client.send(request, stream=True)
            headers = upstream.headers.copy()
            # Redirects need their headers/cookies, never their potentially huge body.
            empty = (
                method == "HEAD"
                or upstream.status_code in (204, 304)
                or (upstream.is_redirect and bool(headers.get("location")))
            )
            payload = bytearray()
            if not empty:
                if "text/event-stream" in headers.get("content-type", "").lower():
                    raise ExternalServiceError("Live streams require Open with extension.")
                length = headers.get("content-length")
                if length:
                    try:
                        if int(length) > MAX_PROXY_RESPONSE_BYTES:
                            raise ExternalServiceError(
                                "This response is too large for preview. Open with extension."
                            )
                    except ValueError as exc:
                        raise ExternalServiceError(
                            "The website returned an invalid response length."
                        ) from exc
                encoding = headers.get("content-encoding", "identity").lower().strip()
                if encoding not in ("", "identity", "gzip", "deflate"):
                    raise ExternalServiceError("This response format requires Open with extension.")
                decoder = (
                    zlib.decompressobj(
                        16 + zlib.MAX_WBITS if encoding == "gzip" else zlib.MAX_WBITS
                    )
                    if encoding in ("gzip", "deflate")
                    else None
                )
                wire_bytes = 0
                async for raw in upstream.aiter_raw(chunk_size=65536):
                    wire_bytes += len(raw)
                    if wire_bytes > MAX_PROXY_RESPONSE_BYTES:
                        raise ExternalServiceError(
                            "This response is too large for preview. Open with extension."
                        )
                    remaining = MAX_PROXY_RESPONSE_BYTES - len(payload)
                    decoded = decoder.decompress(raw, remaining + 1) if decoder else raw
                    if len(decoded) > remaining or (decoder and decoder.unconsumed_tail):
                        raise ExternalServiceError(
                            "This response is too large for preview. Open with extension."
                        )
                    payload.extend(decoded)
                if decoder and (not decoder.eof or decoder.unused_data):
                    raise ExternalServiceError(
                        "The compressed response could not be read safely. Open with extension."
                    )
            headers.pop("content-encoding", None)
            headers.pop("content-length", None)
            return httpx.Response(
                upstream.status_code, headers=headers, content=bytes(payload), request=request
            )
    except TimeoutError as exc:
        raise ExternalServiceError(
            "The website took too long to respond. Open with extension."
        ) from exc
    except zlib.error as exc:
        raise ExternalServiceError(
            "The website returned invalid compressed content. Open with extension."
        ) from exc
    finally:
        if upstream is not None:
            await upstream.aclose()


# Bot protection answers a datacenter fetch (the review proxy) with an interstitial whose
# script would loop forever in the preview. Recognise it and tell the dashboard at once,
# which then shows the feedback on its screenshots (TDR-0197).
_CHALLENGE_MARKERS = (
    "<title>just a moment",
    "<title>attention required",
    "/cdn-cgi/challenge-platform",
    "cf-browser-verification",
    "checking your browser",
    "verify you are human",
    "ddos-guard",
    "_incapsula_resource",
    "px-captcha",
)
_BLOCKED_PAGE = (
    b'<!doctype html><html><head><meta charset="utf-8"><title>Preview blocked</title></head>'
    b'<body style="font:14px/1.5 system-ui,sans-serif;padding:24px;color:#333">'
    b"<p>This website's bot protection didn't let Backline's preview in. Review it with the "
    b"Backline browser extension instead.</p>"
    b'<script>try{parent.postMessage({type:"backline:site-blocked"},"*")}catch(e){}</script>'
    b"</body></html>"
)


def _is_bot_challenge(upstream: httpx.Response) -> bool:
    if upstream.headers.get("cf-mitigated", "").lower() == "challenge":
        return True
    if upstream.status_code not in (403, 429, 503):
        return False
    head = upstream.text[:20_000].lower()
    return any(marker in head for marker in _CHALLENGE_MARKERS)


def _forwarded_headers(headers: Mapping[str, str]) -> dict[str, str]:
    forwarded: dict[str, str] = {}
    for name, value in headers.items():
        lowered = name.lower()
        if lowered in _FORWARDED_REQUEST_HEADERS or (
            lowered.startswith("x-") and not lowered.startswith(_BLOCKED_CUSTOM_HEADER_PREFIXES)
        ):
            forwarded[lowered] = value
    return forwarded


def _without_guest_handoff_params(query: str) -> str:
    """Keep the website's query bytes/order, but never forward Backline's guest
    handoff fields to it. Re-encoding every parameter would change some sites' URLs."""
    return "&".join(
        part
        for part in query.split("&")
        if unquote_plus(part.partition("=")[0]) not in _GUEST_HANDOFF_PARAMS
    )


def _without_guest_handoff_from_url(url: str) -> str:
    parsed = urlsplit(url)
    return urlunsplit(parsed._replace(query=_without_guest_handoff_params(parsed.query)))


def _cookie_prefix(share_token: str) -> str:
    """Session cookies live in the reviewer's browser on Backline's own origin, so they
    are namespaced per share link. Two things fall out of that: Backline's own cookies
    can never be mistaken for the reviewed site's and forwarded upstream, and two share
    links pointing at two different sites can't read each other's session. `Path` below
    enforces the same split a second time, at the browser."""
    return f"blp_{share_token}_"


def _cookies_for_upstream(cookie_header: str, share_token: str) -> dict[str, str]:
    prefix = _cookie_prefix(share_token)
    cookies: dict[str, str] = {}
    for part in cookie_header.split(";"):
        name, _, value = part.strip().partition("=")
        if name.startswith(prefix) and len(name) > len(prefix):
            cookies[name[len(prefix) :]] = value
    return cookies


def _session_cookie_headers(jar: http.cookiejar.CookieJar, share_token: str) -> tuple[str, ...]:
    """Mirrors the site's own cookies back to the reviewer under Backline's origin.

    The canvas is an iframe on the dashboard's origin pointing at the API's, which is
    cross-site in production - so these need SameSite=None, and `Partitioned` (CHIPS) so
    they survive third-party cookie restrictions by being keyed to the dashboard page
    that opened them. Locally both run on localhost, which is same-site, so Lax applies
    and Secure/Partitioned can't (there's no HTTPS to carry them). Same environment
    split as the refresh cookie in modules/auth/router.py."""
    secure = get_settings().environment != "local"
    prefix = _cookie_prefix(share_token)
    path = f"/proxy/{share_token}"
    headers: list[str] = []
    for cookie in jar:
        parts = [f"{prefix}{cookie.name}={cookie.value or ''}", f"Path={path}"]
        if cookie.expires:
            expires = datetime.fromtimestamp(cookie.expires, UTC)
            parts.append(f"Expires={format_datetime(expires, usegmt=True)}")
        # The reviewed page's own scripts may need to read its cookies, so whether they
        # can is the site's call, not ours.
        if cookie.has_nonstandard_attr("HttpOnly"):
            parts.append("HttpOnly")
        if secure:
            parts.extend(["Secure", "SameSite=None", "Partitioned"])
        else:
            parts.append("SameSite=Lax")
        headers.append("; ".join(parts))
    return tuple(headers)


def _legacy_set_cookies(values: list[str], share_token: str) -> tuple[str, ...]:
    """Keep raw deletion/rotation headers that no longer exist in httpx's jar."""
    headers: list[str] = []
    secure = get_settings().environment != "local"
    for value in values:
        parsed = SimpleCookie()
        try:
            parsed.load(value)
        except CookieError:
            continue
        for name, cookie in parsed.items():
            parts = [
                f"{_cookie_prefix(share_token)}{name}={cookie.coded_value}",
                f"Path=/proxy/{share_token}",
            ]
            if cookie["expires"]:
                parts.append(f"Expires={cookie['expires']}")
            if cookie["max-age"]:
                parts.append(f"Max-Age={cookie['max-age']}")
            if cookie["httponly"]:
                parts.append("HttpOnly")
            parts.extend(["Secure", "SameSite=None", "Partitioned"] if secure else ["SameSite=Lax"])
            headers.append("; ".join(parts))
    return tuple(headers)


def _upstream_referer(referer: str | None, *, share_token: str, target_origin: str) -> str | None:
    """The browser's Referer points at Backline's proxy URL; a site checking it (or
    Origin) against its own host would reject the form. Mapped back to the address the
    same page really has on the site, which is where the form was served from."""
    if not referer:
        return None
    marker = f"/proxy/{share_token}"
    index = referer.find(marker)
    if index == -1:
        return None
    return _without_guest_handoff_from_url(
        f"{target_origin}{referer[index + len(marker) :] or '/'}"
    )


def _location_for_browser(
    location: str, *, base_url: str, target_origin: str, share_token: str
) -> str:
    """Keeps a post-login redirect inside the proxy. A redirect somewhere else entirely
    (an SSO host, say) is returned as the absolute URL it is - Backline has no share
    link for that origin and shouldn't invent one."""
    absolute = str(httpx.URL(base_url).join(location))
    parsed = urlsplit(absolute)
    if f"{parsed.scheme}://{parsed.netloc}" != target_origin:
        return absolute
    rest = parsed.path or "/"
    if parsed.query:
        rest += f"?{parsed.query}"
    return f"/proxy/{share_token}{rest}"


def _fetch_metadata(headers: Mapping[str, str]) -> dict[str, str]:
    """Sec-Fetch-* as the site would see them had the reviewer opened it directly. The
    canvas is an iframe on another site, so the browser describes each page load as a
    cross-site iframe navigation - exactly what a Fetch Metadata isolation policy exists
    to refuse. The page's own requests are same-origin, as they'd be on the real site."""
    lowered = {name.lower(): value for name, value in headers.items()}
    mode = lowered.get("sec-fetch-mode")
    if not mode:
        return {}
    metadata = {"sec-fetch-mode": mode}
    for name in ("sec-fetch-dest", "sec-fetch-site", "sec-fetch-user"):
        if name in lowered:
            metadata[name] = lowered[name]
    if mode == "navigate":
        metadata["sec-fetch-dest"] = "document"
        if metadata.get("sec-fetch-site") in ("cross-site", "same-site"):
            metadata["sec-fetch-site"] = "none"
    return metadata


def _preview_referer(referer: str | None, *, request_host: str, target_origin: str) -> str | None:
    """On a preview origin the page's path *is* the site's path, so only the origin needs
    swapping. A Referer from anywhere else (the dashboard framing the canvas) is dropped,
    as a browser landing on the site from a bookmark would send none."""
    if not referer:
        return None
    parsed = urlsplit(referer)
    if not request_host or parsed.netloc.lower() != request_host.lower():
        return None
    rest = parsed.path or "/"
    if parsed.query:
        rest += f"?{parsed.query}"
    return _without_guest_handoff_from_url(f"{target_origin}{rest}")


def _preview_location(location: str, *, base_url: str, target_origin: str) -> str:
    absolute = str(httpx.URL(base_url).join(location))
    if not _same_reviewed_site(absolute, target_origin):
        return absolute
    parsed = urlsplit(absolute)
    rest = parsed.path or "/"
    if parsed.query:
        rest += f"?{parsed.query}"
    if parsed.fragment:
        rest += f"#{parsed.fragment}"
    return rest


_DROPPED_COOKIE_ATTRIBUTES = frozenset({"domain", "samesite", "secure", "partitioned"})


def _preview_set_cookies(values: list[str]) -> tuple[str, ...]:
    """The site's own Set-Cookie headers, relayed under their real names - the page's
    scripts read cookies like `csrftoken`/`XSRF-TOKEN` by name to build a login request.
    Path, expiry and HttpOnly stay the site's call; Domain can't (it names the real
    host), and SameSite/Secure/Partitioned are what let a cookie live in the cross-site
    canvas iframe at all. Relaying headers rather than a cookie jar also carries
    deletions through, which is how a sign-out actually signs out."""
    suffix = (
        "Secure; SameSite=None; Partitioned" if preview_cookies_can_be_secure() else "SameSite=Lax"
    )
    relayed: list[str] = []
    for value in values:
        pair, *attributes = value.split(";")
        if "=" not in pair:
            continue
        kept = [
            attribute.strip()
            for attribute in attributes
            if attribute.strip()
            and attribute.split("=", 1)[0].strip().lower() not in _DROPPED_COOKIE_ATTRIBUTES
        ]
        relayed.append("; ".join([pair.strip(), *kept, suffix]))
    return tuple(relayed)


def _same_reviewed_site(url: str, target_origin: str) -> bool:
    """Treat the common apex/www redirect as the same site, but not arbitrary hosts."""
    candidate = urlsplit(url)
    target = urlsplit(target_origin)
    candidate_host = (candidate.hostname or "").lower().removeprefix("www.")
    target_host = (target.hostname or "").lower().removeprefix("www.")
    safe_scheme = candidate.scheme == target.scheme or (
        target.scheme == "http" and candidate.scheme == "https"
    )
    return safe_scheme and candidate_host == target_host and candidate.port == target.port


def _widget_sdk_version() -> str:
    """Cache-busting query param for the injected <script src> below - every proxy-mode
    guest is served the same static /widget/sdk.js URL, so without this, a guest whose
    browser already cached an older bundle would keep running that stale code
    indefinitely (even past a real fix landing) until they happened to hard-refresh.
    Tied to the built file's own mtime rather than a hardcoded version, so a fresh
    `pnpm build` here is picked up on the very next guest page load, no deploy-time
    coordination needed. Snippet mode (the agency's own `<script>` tag on their own
    site) isn't covered by this - that embed is outside anything this proxy serves."""
    try:
        return str(int(_WIDGET_SDK_PATH.stat().st_mtime))
    except OSError:
        return "0"


def _proxy_marker(share_token: str) -> str:
    """Runs before any of the page's own scripts: names the review link this proxy is
    serving, so a Backline snippet the site already embeds (with its own link) stands
    down instead of starting a second toolbar that the review session doesn't match."""
    token = json.dumps(share_token)
    return f"<script data-backline-proxy>window.__backlineProxyToken={token};</script>"


def _widget_script_tag(share_token: str) -> str:
    base = get_settings().public_api_base_url
    return (
        f'<script src="{base}/widget/sdk.js?v={_widget_sdk_version()}"></script>'
        f"<script>window.Backline && window.Backline.init("
        f'{{shareToken: "{share_token}", apiBaseUrl: "{base}"}});</script>'
    )


async def fetch_proxied_resource(
    db: AsyncIOMotorDatabase[dict[str, Any]],
    *,
    share_token: str,
    path: str,
    query_string: str,
    incoming: ProxyRequest | None = None,
) -> ProxiedResponse:
    """Proxy/link mode (03-System-Architecture.md §3.3): fetches the target site's own
    response server-side and, only for HTML, injects the Review SDK and rewrites
    same-origin links to keep subsequent navigation on the proxy. Non-HTML (images,
    CSS, JS, fonts) passes through unmodified.

    Forms and the session they establish are carried too (docs/tdr/0026), and so are
    the requests a page's own scripts make - a fetch/XHR login, SPA navigation - via
    the interceptor injected into every HTML page (docs/tdr/0035). On a link's own
    preview origin (docs/tdr/0040) the site runs at its real paths with its real cookie
    names; the legacy `/proxy/{token}/` path mode is kept for older embeds. Still out of
    scope: WebSockets, streamed responses, and a site's API on a separate domain."""
    link = await ShareLinkRepository(db).find_by_token(share_token)
    if link is None:
        raise NotFoundError("This review link doesn't exist.")
    if link["revoked_at"] is not None:
        raise ConflictError("This review link has been revoked.")
    if link.get("expires_at") and link["expires_at"] <= datetime.now(UTC):
        raise ConflictError("This review link has expired.")

    project = await ProjectRepository(db).find_by_id(link["project_id"])
    if project is None:
        raise NotFoundError("Project not found.")
    if project.get("archived_at"):
        raise NotFoundError(ARCHIVED_REVIEW_MESSAGE, details={"reason": "project_archived"})
    target_origin = review_origin(project["target_origin"])

    upstream_url = f"{target_origin}/{path.lstrip('/')}"
    website_query = _without_guest_handoff_params(query_string)
    if website_query:
        upstream_url += f"?{website_query}"

    request = incoming or ProxyRequest()
    method = request.method.upper()

    # SSRF guard (target_origin is validated as a non-private IP literal at save time,
    # but a hostname's DNS can still resolve internally, and a redirect can repoint to
    # an internal address mid-request) - resolve and reject before every hop, following
    # redirects manually instead of letting httpx auto-follow them unchecked.
    # getaddrinfo blocks; run inline it stalled the whole event loop, so a page's dozens
    # of concurrent asset requests were resolved one after another (and timed out under
    # load). Same move browser_render/service.py already makes.
    try:
        await asyncio.to_thread(assert_safe_to_fetch, upstream_url)
    except ValueError as exc:
        raise ExternalServiceError(str(exc)) from exc

    # Forwarded first so the values Backline must control (below) always win over
    # anything the page sent.
    upstream_headers = _forwarded_headers(request.headers)
    upstream_headers.update(_fetch_metadata(request.headers))
    upstream_headers["user-agent"] = request.headers.get("user-agent") or "BacklineProxy/1.0"
    upstream_headers["origin"] = target_origin
    if request.content_type:
        upstream_headers["content-type"] = request.content_type
    if request.preview_host:
        referer = _preview_referer(
            request.referer,
            request_host=request.headers.get("host", ""),
            target_origin=target_origin,
        )
        # The preview origin belongs to this one link, so every cookie it holds is the
        # reviewed site's own - sent on exactly as the browser sent it.
        if request.cookie_header:
            upstream_headers["cookie"] = request.cookie_header
    else:
        referer = _upstream_referer(
            request.referer, share_token=share_token, target_origin=target_origin
        )
    if referer:
        upstream_headers["referer"] = referer

    # Each client gets an isolated cookie jar. Its transport view has a no-op close, so
    # closing the client cannot tear down the shared pool underneath other requests.
    # trust_env=False so neither an env HTTP proxy (which would defeat the SSRF guard's
    # own resolution) nor ~/.netrc credentials ever apply to a reviewed site.
    client = httpx.AsyncClient(
        transport=_shared_transport_view(),
        timeout=httpx.Timeout(20.0, connect=8.0),
        follow_redirects=False,
        headers=upstream_headers,
        trust_env=False,
    )
    try:
        if request.preview_host:
            # Redirects go back to the browser rather than being followed here, so its
            # address bar - which the site's own router reads - always names the page
            # it's showing, and each hop's cookies land before the next request (which
            # is a fresh proxied request, SSRF guard included). The exception is a hop
            # that only changes the origin (TDR-0255), which is followed here.
            upstream, early, set_cookies = await _fetch_preview(
                client,
                method=method,
                upstream_url=upstream_url,
                body=request.body,
                target_origin=target_origin,
            )
            if early is not None:
                return early
        else:
            upstream, early, cookie_events = await _fetch_legacy(
                client,
                method=method,
                upstream_url=upstream_url,
                body=request.body,
                cookie_header=request.cookie_header,
                share_token=share_token,
                target_origin=target_origin,
            )
            if early is not None:
                return early
            set_cookies = (
                *_session_cookie_headers(client.cookies.jar, share_token),
                *cookie_events,
            )
    except httpx.HTTPError as exc:
        # Not the raw error: it can name internal hosts and is shown to clients.
        raise ExternalServiceError(
            "Could not reach the reviewed site. It may be down or blocking previews."
        ) from exc
    finally:
        await client.aclose()

    content_type = upstream.headers.get("content-type", "application/octet-stream")

    # A reviewed site's assets and document viewers may probe with HEAD. There is no
    # body to rewrite or inject into, even when the corresponding GET is HTML.
    if method == "HEAD":
        return ProxiedResponse(
            status_code=upstream.status_code,
            content_type=content_type,
            body=b"",
            set_cookies=set_cookies,
            extra_headers=tuple(
                (name, value)
                for name in _PASSTHROUGH_RESPONSE_HEADERS
                if (value := upstream.headers.get(name)) is not None
            ),
        )

    if "text/html" in content_type and _is_bot_challenge(upstream):
        return ProxiedResponse(
            status_code=upstream.status_code,
            content_type="text/html; charset=utf-8",
            body=_BLOCKED_PAGE,
            set_cookies=set_cookies,
        )

    if "text/html" in content_type:
        proxy_prefix = "" if request.preview_host else f"/proxy/{share_token}"
        cookie_attributes = (
            "; Secure; SameSite=None; Partitioned"
            if request.preview_host and preview_cookies_can_be_secure()
            else ""
        )
        html = upstream.text
        rewritten = rewrite_html(
            html,
            target_origin=target_origin,
            proxy_prefix=proxy_prefix,
            widget_script_tag=_widget_script_tag(share_token),
            head_script=_proxy_marker(share_token)
            + build_interceptor_script(
                proxy_prefix=proxy_prefix,
                target_origin=target_origin,
                cookie_attributes=cookie_attributes,
            ),
        )
        return ProxiedResponse(
            status_code=upstream.status_code,
            content_type=content_type,
            body=rewritten.encode(),
            set_cookies=set_cookies,
        )

    return ProxiedResponse(
        status_code=upstream.status_code,
        content_type=content_type,
        body=upstream.content,
        set_cookies=set_cookies,
        extra_headers=tuple(
            (name, value)
            for name in _PASSTHROUGH_RESPONSE_HEADERS
            if (value := upstream.headers.get(name)) is not None
        ),
    )


def _only_moves_origin(current: str, following: str, target_origin: str) -> bool:
    """An apex/www or http/https hop on the reviewed site that keeps the path and query.
    The preview origin stands for both addresses, so handing this redirect back would
    make the browser ask for exactly what it just asked for, until it gives up."""
    before, after = urlsplit(current), urlsplit(following)
    return (
        _same_reviewed_site(following, target_origin)
        and (before.scheme, before.netloc) != (after.scheme, after.netloc)
        and (before.path or "/", before.query) == (after.path or "/", after.query)
    )


async def _fetch_preview(
    client: httpx.AsyncClient,
    *,
    method: str,
    upstream_url: str,
    body: bytes,
    target_origin: str,
) -> tuple[httpx.Response, ProxiedResponse | None, tuple[str, ...]]:
    """A link's own preview origin: the upstream response to render, or the redirect to
    hand back to the browser, with the site's cookies from every hop."""
    next_url, next_method = upstream_url, method
    cookies: list[str] = []
    for _ in range(MAX_REDIRECTS + 1):
        upstream = await _bounded_request(
            client, next_method, next_url, content=body if next_method != "GET" else None
        )
        cookies.extend(_preview_set_cookies(upstream.headers.get_list("set-cookie")))
        location = upstream.headers.get("location")
        if upstream.status_code not in (301, 302, 303, 307, 308) or not location:
            return upstream, None, tuple(cookies)
        following = str(httpx.URL(next_url).join(location))
        if not _only_moves_origin(next_url, following, target_origin):
            redirect = ProxiedResponse(
                status_code=upstream.status_code,
                content_type="text/plain",
                body=b"",
                set_cookies=tuple(cookies),
                location=_preview_location(
                    location, base_url=next_url, target_origin=target_origin
                ),
            )
            return upstream, redirect, tuple(cookies)
        try:
            await asyncio.to_thread(assert_safe_to_fetch, following)
        except ValueError as exc:
            raise ExternalServiceError(str(exc)) from exc
        next_url = following
        if upstream.status_code == 303 and next_method != "HEAD":
            next_method = "GET"
        # The site now sees the reviewer on the address it moved them to.
        moved = urlsplit(following)
        client.headers["origin"] = f"{moved.scheme}://{moved.netloc}"
    raise ExternalServiceError("This website redirected too many times. Open with extension.")


async def _fetch_legacy(
    client: httpx.AsyncClient,
    *,
    method: str,
    upstream_url: str,
    body: bytes,
    cookie_header: str,
    share_token: str,
    target_origin: str,
) -> tuple[httpx.Response, ProxiedResponse | None, tuple[str, ...]]:
    """The `/proxy/{token}/` path mode on the API origin, unchanged since docs/tdr/0035:
    a response to hand straight back (a redirect) or the upstream response to render."""
    # Seeded from the reviewer's browser so an established session keeps working
    # on every later request; httpx then keeps the jar up to date across redirect
    # hops, which is where a login's cookie usually arrives.
    upstream_host = httpx.URL(upstream_url).host
    for name, value in _cookies_for_upstream(cookie_header, share_token).items():
        client.cookies.set(name, value, domain=upstream_host)
    cookie_events: list[str] = []

    if method != "GET":
        # A form submission is answered with the redirect itself rather than followed
        # here: the reviewer's browser makes the next hop, so the frame's URL ends up on
        # the page it's actually showing (and the session cookie rides along on this
        # response). Keep the upstream status: 307/308 must replay the method and body,
        # while 303 intentionally switches to GET. A script's fetch/XHR login that
        # answers with JSON instead falls through to the passthrough.
        upstream = await _bounded_request(client, method, upstream_url, content=body)
        cookie_events.extend(
            _legacy_set_cookies(upstream.headers.get_list("set-cookie"), share_token)
        )
        location = upstream.headers.get("location")
        if upstream.status_code in (301, 302, 303, 307, 308) and location:
            return (
                upstream,
                ProxiedResponse(
                    status_code=upstream.status_code,
                    content_type="text/plain",
                    body=b"",
                    set_cookies=(
                        *_session_cookie_headers(client.cookies.jar, share_token),
                        *cookie_events,
                    ),
                    location=_location_for_browser(
                        location,
                        base_url=upstream_url,
                        target_origin=target_origin,
                        share_token=share_token,
                    ),
                ),
                tuple(cookie_events),
            )
        return upstream, None, tuple(cookie_events)

    next_url = upstream_url
    for _ in range(MAX_REDIRECTS + 1):
        upstream = await _bounded_request(client, "GET", next_url)
        cookie_events.extend(
            _legacy_set_cookies(upstream.headers.get_list("set-cookie"), share_token)
        )
        if upstream.status_code not in (301, 302, 303, 307, 308):
            return upstream, None, tuple(cookie_events)
        location = upstream.headers.get("location")
        if not location:
            return upstream, None, tuple(cookie_events)
        next_url = str(httpx.URL(next_url).join(location))
        if not _same_reviewed_site(next_url, target_origin):
            return (
                upstream,
                ProxiedResponse(
                    status_code=303,
                    content_type="text/plain",
                    body=b"",
                    set_cookies=(
                        *_session_cookie_headers(client.cookies.jar, share_token),
                        *cookie_events,
                    ),
                    location=next_url,
                ),
                tuple(cookie_events),
            )
        try:
            await asyncio.to_thread(assert_safe_to_fetch, next_url)
        except ValueError as exc:
            raise ExternalServiceError(str(exc)) from exc
    raise ExternalServiceError("Too many redirects while reaching the reviewed site.")
