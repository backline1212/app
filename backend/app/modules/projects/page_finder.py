"""Finds the other pages of a website from its address (TDR-0258).

Reads the sitemaps named in robots.txt (or /sitemap.xml), following sitemap indexes, then
the links on the start page. Only pages of the same site (apex and www count as one) are
kept, and nothing is rendered or run.

Requests go through the SSRF-guarded client, which checks every connection, redirects
included. Responses are asked for uncompressed and bounded after decompression, sitemaps
are read with a pattern rather than an XML parser, and the whole search has caps on time,
sitemaps and addresses.
"""

import asyncio
import re
import zlib
from dataclasses import dataclass
from html import unescape
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import httpx

from app.core.ssrf_guard import guarded_client
from app.modules.pages.url_normalize import normalize_url
from app.modules.projects.schemas import normalize_origin

MAX_BYTES = 5_000_000
MAX_SITEMAPS = 20
MAX_FOUND = 5_000
MAX_RETURNED = 200
MAX_URL_LENGTH = 2_000
DEADLINE_SECONDS = 20.0

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Backline-Pages"
)
_NOT_A_PAGE = re.compile(
    r"\.(avif|bmp|css|csv|docx?|gif|gz|ico|jpe?g|js|json|mp3|mp4|pdf|png|pptx?|rss|svg|txt|"
    r"webm|webmanifest|webp|woff2?|xlsx?|xml|zip)$",
    re.IGNORECASE,
)
_SITEMAP_LINE = re.compile(r"^[ \t]*sitemap:[ \t]*(\S+)", re.IGNORECASE | re.MULTILINE)
_LOCATION = re.compile(r"<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)")


@dataclass(frozen=True)
class FoundPages:
    url: str
    pages: list[str]
    total: int
    # The search stopped at a limit, so the site may have more pages than `total`.
    partial: bool


class _Links(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.found: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "a" and (href := dict(attrs).get("href")):
            self.found.append(href.strip())


def _site(url: str) -> str:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().removeprefix("www.")
    return f"{host}:{parts.port}" if parts.port else host


class _Collector:
    def __init__(self, start: str) -> None:
        self.site = _site(start)
        self.origin = urlsplit(start)
        # Normalized address -> address, in the order found.
        self.pages: dict[str, str] = {}
        self.partial = False

    def add(self, url: str) -> None:
        try:
            parts = urlsplit(url)
            if parts.scheme not in ("http", "https") or _site(url) != self.site:
                return
        except ValueError:
            return
        if len(url) > MAX_URL_LENGTH or _NOT_A_PAGE.search(parts.path):
            return
        # One address per page: the host and scheme the site answered on.
        address = normalize_url(
            parts._replace(scheme=self.origin.scheme, netloc=self.origin.netloc).geturl()
        )
        if address in self.pages:
            return
        if len(self.pages) >= MAX_FOUND:
            self.partial = True
            return
        self.pages[address] = address


async def _read(client: httpx.AsyncClient, url: str) -> tuple[int, str, str]:
    """(status, text, final address), reading no more than the size limit."""
    async with client.stream("GET", url) as response:
        if response.status_code != 200:
            return response.status_code, "", str(response.url)
        data = bytearray()
        async for chunk in response.aiter_raw(chunk_size=65_536):
            data.extend(chunk)
            if len(data) >= MAX_BYTES:
                break
        encoding = response.headers.get("content-encoding", "").lower().strip()
        body = bytes(data[:MAX_BYTES])
        # A server may compress anyway, and a sitemap.xml.gz is compressed itself.
        for _ in range(2):
            if body[:2] != b"\x1f\x8b" and encoding != "deflate":
                break
            window = zlib.MAX_WBITS if encoding == "deflate" else 16 + zlib.MAX_WBITS
            body = zlib.decompressobj(window).decompress(body, MAX_BYTES)
            encoding = ""
        return 200, body.decode("utf-8", errors="replace"), str(response.url)


async def _search(client: httpx.AsyncClient, html: str, start: str, found: _Collector) -> None:
    links = _Links()
    links.feed(html)
    try:
        _, robots, _ = await _read(client, urljoin(start, "/robots.txt"))
    except (httpx.HTTPError, ValueError, OSError, zlib.error):
        robots = ""
    queue = _SITEMAP_LINE.findall(robots) or [urljoin(start, "/sitemap.xml")]
    seen: set[str] = set()
    while queue:
        sitemap = queue.pop(0)
        if sitemap in seen or _site(sitemap) != found.site:
            continue
        if len(seen) >= MAX_SITEMAPS or found.partial:
            found.partial = True
            break
        seen.add(sitemap)
        try:
            _, body, _ = await _read(client, sitemap)
        except (httpx.HTTPError, ValueError, OSError, zlib.error):
            continue
        locations = [unescape(value) for value in _LOCATION.findall(body)]
        if "<sitemapindex" in body:
            queue.extend(locations)
        else:
            for location in locations:
                found.add(location)
    for href in links.found:
        try:
            found.add(urljoin(start, href))
        except ValueError:
            continue


async def find_pages(raw: str) -> FoundPages:
    """Raises ValueError for an address that can't be used or doesn't answer with a page."""
    address = normalize_origin(raw)
    async with guarded_client(
        timeout=httpx.Timeout(8.0, connect=5.0),
        follow_redirects=True,
        max_redirects=5,
        headers={
            "User-Agent": _USER_AGENT,
            "Accept": "text/html,application/xml,text/plain;q=0.9,*/*;q=0.5",
            "Accept-Encoding": "identity",
        },
    ) as client:
        try:
            async with asyncio.timeout(DEADLINE_SECONDS):
                status, html, final = await _read(client, address)
        except (TimeoutError, httpx.HTTPError, OSError, zlib.error) as exc:
            raise ValueError("Backline couldn't reach this address.") from exc
        if status != 200:
            raise ValueError(f"The site answered with error {status}.")
        found = _Collector(final)
        found.add(final)
        try:
            async with asyncio.timeout(DEADLINE_SECONDS):
                await _search(client, html, final, found)
        except TimeoutError:
            found.partial = True
    first = normalize_url(final)
    # The start page, then shallower paths first.
    ordered = sorted(
        found.pages,
        key=lambda url: (url != first, urlsplit(url).path.rstrip("/").count("/"), url),
    )
    return FoundPages(
        url=first,
        pages=ordered[:MAX_RETURNED],
        total=len(ordered),
        partial=found.partial,
    )
