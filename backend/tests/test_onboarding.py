"""Onboarding: a new workspace starts empty (TDR-0246), and every new project gets the
"install-free path first" default share link (03-System-Architecture.md §3.3)."""

import pytest
from httpx import AsyncClient

from tests.helpers import create_workspace_and_get_owner_token, login_via_otp, switch_workspace


async def test_new_workspace_starts_without_projects(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TDR-0246: no example project, for a first workspace or any later one."""
    workspace_id, owner_token = await create_workspace_and_get_owner_token(
        client, monkeypatch, email="onboard1@example.com", code="910001", workspace_name="OB1"
    )
    projects = await client.get(
        f"/api/v1/workspaces/{workspace_id}/projects",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert projects.status_code == 200
    assert projects.json() == []

    login = await login_via_otp(client, monkeypatch, "onboard1@example.com", "910003")
    raw_token = login["access_token"]
    second_ws = await client.post(
        "/api/v1/workspaces",
        json={"name": "OB1-B"},
        headers={"Authorization": f"Bearer {raw_token}"},
    )
    assert second_ws.status_code == 201
    second_id = second_ws.json()["id"]
    second_token = await switch_workspace(client, raw_token, second_id)
    second = await client.get(
        f"/api/v1/workspaces/{second_id}/projects",
        headers={"Authorization": f"Bearer {second_token}"},
    )
    assert second.json() == []


async def test_new_project_is_created_with_a_default_proxy_share_link(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace_id, owner_token = await create_workspace_and_get_owner_token(
        client, monkeypatch, email="onboard3@example.com", code="910004", workspace_name="OB3"
    )
    headers = {"Authorization": f"Bearer {owner_token}"}

    created = await client.post(
        f"/api/v1/workspaces/{workspace_id}/projects",
        json={"name": "Client Site", "target_origin": "https://client-site.example.com"},
        headers=headers,
    )
    assert created.status_code == 201
    project_id = created.json()["id"]

    links = await client.get(f"/api/v1/projects/{project_id}/share-links", headers=headers)
    assert links.status_code == 200
    assert len(links.json()) == 1
    link = links.json()[0]
    assert link["mode"] == "proxy"
    assert link["has_passcode"] is False
    assert link["revoked_at"] is None
