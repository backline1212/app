#!/usr/bin/env python3
"""Backline AI connector: answers your Backline AI chat with Claude Code on this
computer, so it uses your own Claude sign-in. Needs Python 3.10+ and Claude Code.

    python backline_connector.py --url https://your-backline-api --key bl_mcp_...

The address and key are saved in ~/.backline-connector.json, so afterwards it is just
`python backline_connector.py`. `--forget` deletes that file. It only makes outgoing
requests; nothing on this computer listens for connections.

Claude is started with no file, shell or web tools, and can only read your Backline
tickets. Changes are proposed in the chat for you to approve there.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

CONFIG = Path.home() / ".backline-connector.json"
POLL_SECONDS = 4
ANSWER_SECONDS = 200
# How often the answer written so far is sent, so it appears as it is typed.
PROGRESS_SECONDS = 0.8
READ_TOOLS = (
    "list_projects",
    "list_tickets",
    "get_ticket",
    "get_ticket_screenshot",
    "generate_implementation_prompt",
    "list_project_deployments",
)
WRITE_TOOLS = ("reply_to_ticket", "update_ticket", "submit_fix", "send_ticket_to_tracker")


class ApiFailure(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def post(url: str, key: str, path: str, body: Any = None) -> Any:
    request = urllib.request.Request(
        url + path,
        data=json.dumps(body or {}).encode(),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read()
    except urllib.error.HTTPError as exc:
        raise ApiFailure(exc.code, f"Backline answered {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ApiFailure(0, f"Can't reach Backline at {url}") from exc
    return json.loads(text) if text else {}


def read_answer(lines: Any, show: Callable[[str], bool]) -> tuple[bool, Any]:
    """(still wanted, Claude Code's final result) from its streamed output."""
    partial, sent, result = "", 0.0, None
    for line in lines:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "result":
            result = event
        elif event.get("type") == "stream_event":
            inner = event.get("event") or {}
            delta = inner.get("delta") or {}
            if inner.get("type") == "message_start":
                partial = ""  # a new turn, after looking something up
            elif delta.get("type") == "text_delta":
                partial += delta.get("text", "")
                if time.monotonic() - sent >= PROGRESS_SECONDS:
                    sent = time.monotonic()
                    if not show(partial[:40_000]):
                        return False, None
    return True, result


def ask_claude(
    claude: str,
    url: str,
    key: str,
    job: dict[str, str],
    model: str | None,
    show: Callable[[str], bool],
) -> dict[str, str] | None:
    """The answer to send back, or None if it was cancelled in Backline."""
    with tempfile.TemporaryDirectory(prefix="backline-ai-", ignore_cleanup_errors=True) as folder:
        config = Path(folder) / "mcp.json"
        config.write_text(
            json.dumps(
                {
                    "mcpServers": {
                        "backline": {
                            "type": "http",
                            "url": f"{url}/mcp",
                            "headers": {"Authorization": f"Bearer {key}"},
                        }
                    }
                }
            ),
            encoding="utf-8",
        )
        command = [
            claude,
            "-p",
            "--mcp-config",
            str(config),
            "--strict-mcp-config",
            # No settings, hooks, skills or built-in tools from this computer.
            "--setting-sources",
            "",
            "--disable-slash-commands",
            "--tools",
            "",
            "--allowedTools",
            ",".join(f"mcp__backline__{name}" for name in READ_TOOLS),
            "--disallowedTools",
            ",".join(f"mcp__backline__{name}" for name in WRITE_TOOLS),
            "--no-session-persistence",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
        ]
        if model:
            command += ["--model", model]
        prompt = job["prompt"]
        if claude.lower().endswith((".cmd", ".bat")):
            # Windows batch files can't take a multi-line argument.
            prompt = f"{job['system']}\n\n{prompt}"
        else:
            command += ["--system-prompt", job["system"]]
        timed_out = threading.Event()
        with open(Path(folder) / "errors.txt", "w+", encoding="utf-8", errors="replace") as errors:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=errors,
                cwd=folder,
                text=True,
                encoding="utf-8",
                errors="replace",
            )

            def stop() -> None:
                timed_out.set()
                process.kill()

            timer = threading.Timer(ANSWER_SECONDS, stop)
            timer.start()
            try:
                assert process.stdin is not None and process.stdout is not None
                process.stdin.write(prompt)
                process.stdin.close()
                wanted, output = read_answer(process.stdout, show)
                if wanted:
                    process.wait(timeout=30)
            except (OSError, subprocess.TimeoutExpired):
                wanted, output = True, None
            finally:
                timer.cancel()
                if process.poll() is None:
                    process.kill()
                    process.wait()
            errors.seek(0)
            problem = errors.read()[-800:]
    if not wanted:
        return None
    if timed_out.is_set():
        return {"status": "failed", "error": "Claude Code took too long to answer."}
    if output is None:
        print(problem, file=sys.stderr)
        return {"status": "failed", "error": "Claude Code didn't answer. See the connector window."}
    if output.get("is_error") or process.returncode != 0:
        detail = str(output.get("result") or "Claude Code reported an error.")
        print(detail[:800], file=sys.stderr)
        return {"status": "failed", "error": detail[:480]}
    return {"status": "done", "text": str(output.get("result") or "")[:40_000]}


def progress_sender(url: str, key: str, path: str) -> Callable[[str], bool]:
    def show(text: str) -> bool:
        try:
            post(url, key, f"{path}/progress", {"text": text})
        except ApiFailure as exc:
            return exc.status != 409  # any other hiccup: keep writing
        return True

    return show


def settings(args: argparse.Namespace) -> tuple[str, str]:
    saved = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.exists() else {}
    url = (args.url or saved.get("url") or "").rstrip("/")
    key = args.key or os.environ.get("BACKLINE_KEY") or saved.get("key") or ""
    if not url or not key:
        sys.exit("Run it once with --url and --key (create the key on Backline's AI page).")
    parsed = urllib.parse.urlsplit(url)
    local = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and local):
        sys.exit("Use an https:// address, so your key isn't sent unprotected.")
    return url, key


def main() -> None:
    parser = argparse.ArgumentParser(description="Backline AI connector")
    parser.add_argument("--url", help="Backline API address")
    parser.add_argument("--key", help="Backline API key (or set BACKLINE_KEY)")
    parser.add_argument("--model", help="Claude Code model, e.g. sonnet or haiku")
    parser.add_argument("--once", action="store_true", help="answer one question, then stop")
    parser.add_argument("--forget", action="store_true", help="delete the saved address and key")
    args = parser.parse_args()
    if args.forget:
        CONFIG.unlink(missing_ok=True)
        print("Forgot the saved address and key.")
        return
    url, key = settings(args)
    claude = shutil.which("claude")
    if claude is None:
        sys.exit("Claude Code isn't installed, or `claude` isn't on your PATH.")
    if os.environ.get("ANTHROPIC_API_KEY"):
        print("Note: ANTHROPIC_API_KEY is set, so Claude Code bills that key, not your plan.")

    connected = False
    failing = False
    while True:
        try:
            job = post(url, key, "/api/v1/assistant/connector/claim").get("job")
        except ApiFailure as exc:
            if exc.status in (401, 403):
                sys.exit("Backline rejected the key. Create a new one on the AI page.")
            if not failing:
                print(f"{exc}. Retrying...", flush=True)
            failing = True
            time.sleep(POLL_SECONDS * 2)
            continue
        if not connected or failing:
            if args.url or args.key:
                CONFIG.write_text(json.dumps({"url": url, "key": key}), encoding="utf-8")
                CONFIG.chmod(0o600)
            print(f"Connected to {url}. Leave this window open. Ctrl+C stops it.", flush=True)
        connected, failing = True, False
        if not job:
            time.sleep(POLL_SECONDS)
            continue
        print("Answering a question...", flush=True)
        path = f"/api/v1/assistant/connector/jobs/{job['id']}"
        result = ask_claude(claude, url, key, job, args.model, progress_sender(url, key, path))
        if result is None:
            print("Cancelled in Backline.", flush=True)
        else:
            try:
                post(url, key, path, result)
                print("Answered." if result["status"] == "done" else result["error"], flush=True)
            except ApiFailure as exc:
                print(f"Couldn't send the answer: {exc}", flush=True)
        if args.once:
            return


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
