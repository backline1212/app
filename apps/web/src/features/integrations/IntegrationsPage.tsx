import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";

import { SearchIcon } from "../../components/icons";
import { LoadingScreen } from "../../components/LoadingScreen";
import { qk } from "../../lib/query-keys";
import { useDocumentTitle } from "../../lib/use-document-title";
import type { WorkspaceOut } from "../workspaces/api";
import * as integrationsApi from "./api";
import type { IntegrationOut } from "./api";
import { ConnectForm } from "./components/ConnectForm";
import { ConnectionRow } from "./components/ConnectionRow";
import { ProviderMark } from "./components/ProviderMark";
import { PROVIDER_BY_TYPE, PROVIDERS, type Provider, type ProviderKind } from "./providers";

const SECTIONS: { kind: ProviderKind; title: string; blurb: string }[] = [
  {
    kind: "tracker",
    title: "Issue trackers",
    blurb: "Send any comment to a tracker as an issue or task, from the comment's drawer or from your AI agent.",
  },
  {
    kind: "notifier",
    title: "Notifications",
    blurb: "Post new comments, replies and status changes as they happen. Failed posts are retried for about an hour; if they keep failing, whoever connected it is notified.",
  },
];

type View = "all" | "connected" | ProviderKind;

const VIEWS: { id: View; label: string }[] = [
  { id: "all", label: "All" },
  { id: "connected", label: "Connected" },
  { id: "tracker", label: "Issue trackers" },
  { id: "notifier", label: "Notifications" },
];

export function IntegrationsPage() {
  const { workspace } = useOutletContext<{ workspace: WorkspaceOut }>();
  useDocumentTitle([workspace.name, "Integrations"]);
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const canManage = workspace.role === "owner" || workspace.role === "admin";

  // Which connection's settings are open (?setup=<id>) - set on arrival from an OAuth
  // callback or right after connecting a tracker, so choosing its destination is the
  // obvious next step.
  const openId = searchParams.get("setup");
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set("setup", id);
    else next.delete("setup");
    setSearchParams(next, { replace: true });
  };

  const [connecting, setConnecting] = useState<Provider["type"] | null>(null);
  const [signingSecret, setSigningSecret] = useState<string | null>(null);
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");

  // Escape closes the open connect form, unless something has been typed into it.
  useEffect(() => {
    if (!connecting) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const inputs = document.querySelectorAll<HTMLInputElement>(".bl-int-tile.is-open input:not([type=checkbox])");
      const typed = Array.from(inputs).some((input) => input.value.trim() !== "" && input.value !== "https://gitlab.com");
      if (!typed) setConnecting(null);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [connecting]);

  const integrations = useQuery({
    queryKey: qk.integrations(workspace.id),
    queryFn: () => integrationsApi.listIntegrations(workspace.id),
  });
  const oauthApps = useQuery({
    queryKey: qk.oauthApps(workspace.id),
    queryFn: integrationsApi.listOAuthApps,
    enabled: canManage,
    staleTime: 5 * 60_000,
  });

  function onConnected(integration: IntegrationOut) {
    setConnecting(null);
    setSigningSecret(integration.signing_secret ?? null);
    void queryClient.invalidateQueries({ queryKey: qk.integrations(workspace.id) });
    if (integration.needs_destination) setOpenId(integration.id);
  }

  const connected = integrations.data ?? [];
  const countByType = new Map<string, number>();
  for (const item of connected) countByType.set(item.type, (countByType.get(item.type) ?? 0) + 1);

  const needle = search.trim().toLowerCase();
  const matches = (provider: Provider | undefined, extra = "") =>
    !needle || `${provider?.name ?? ""} ${provider?.blurb ?? ""} ${extra}`.toLowerCase().includes(needle);
  const shownConnections = connected.filter((item) => {
    const provider = PROVIDER_BY_TYPE.get(item.type);
    if (view !== "all" && view !== "connected" && provider?.kind !== view) return false;
    return matches(provider, item.destination_label ?? "");
  });
  const sections = canManage && view !== "connected"
    ? SECTIONS.filter((section) => view === "all" || view === section.kind)
        .map((section) => ({ ...section, providers: PROVIDERS.filter((provider) => provider.kind === section.kind && matches(provider)) }))
        .filter((section) => section.providers.length > 0)
    : [];
  const nothingShown = integrations.isSuccess && shownConnections.length === 0 && sections.length === 0;

  return (
    <main className="bl-wrap bl-integrations">
      <header className="bl-head">
        <div>
          <h1>Integrations</h1>
          <p>
            File feedback in your team's tracker and post it where your team talks. Every integration connects with
            a token or webhook URL - no app review needed.
          </p>
        </div>
      </header>

      {integrations.isError && (
        <p role="alert" className="bl-error">
          {integrations.error instanceof Error ? integrations.error.message : "Could not load integrations."}
        </p>
      )}
      {integrations.isLoading && <LoadingScreen inline />}
      {!canManage && (
        <p className="bl-inline-note bl-int-note">
          Only workspace owners and admins can connect or change integrations. You can send comments to any connected
          tracker from a comment's drawer.
        </p>
      )}

      {signingSecret && (
        <section className="bl-int-secret" aria-label="Webhook signing secret">
          <strong>Webhook signing secret - copy it now, it won't be shown again</strong>
          <input
            readOnly
            className="bl-input bl-mono"
            value={signingSecret}
            onFocus={(event) => event.target.select()}
            aria-label="Signing secret"
          />
          <p className="bl-mono">
            Verify each delivery: HMAC-SHA256 of “&lt;X-Backline-Timestamp&gt;.&lt;raw body&gt;” with this secret must equal
            X-Backline-Signature.
          </p>
          <div>
            <button type="button" className="bl-quiet" onClick={() => setSigningSecret(null)}>
              Done
            </button>
          </div>
        </section>
      )}

      <div className="bl-int-bar">
        <div className="bl-ptabs" role="group" aria-label="Show integrations">
          {VIEWS.map((item) => (
            <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => setView(item.id)}>
              {item.label}
              <span className="bl-count">{item.id === "all" ? PROVIDERS.length : item.id === "connected" ? connected.length : PROVIDERS.filter((provider) => provider.kind === item.id).length}</span>
            </button>
          ))}
        </div>
        <label className="bl-int-find">
          <SearchIcon width={15} height={15} />
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search integrations" aria-label="Search integrations" />
        </label>
      </div>

      {nothingShown && (
        <div className="bl-int-empty" role="status">
          <h2>{needle ? "No integration matches" : "Nothing connected yet"}</h2>
          <p>
            {needle
              ? `Nothing here matches “${search.trim()}”.`
              : canManage
                ? "Connect a tracker or a channel to send feedback where your team works."
                : "An owner or admin can connect a tracker or a channel."}
          </p>
          {(needle || (canManage && view !== "all")) && (
            <button type="button" className="bl-quiet" onClick={() => { setSearch(""); setView("all"); }}>
              {needle ? "Clear search" : "Browse integrations"}
            </button>
          )}
        </div>
      )}

      {shownConnections.length > 0 && (
        <section className="bl-attention bl-int-section">
          <header>
            <h2>
              Connected <span className="bl-count">{connected.length}</span>
            </h2>
          </header>
          <div className="bl-int-list">
            {shownConnections.map((integration) => (
              <ConnectionRow
                key={integration.id}
                integration={integration}
                workspaceId={workspace.id}
                canManage={canManage}
                open={openId === integration.id}
                onToggle={(open) => setOpenId(open ? integration.id : null)}
              />
            ))}
          </div>
        </section>
      )}

      {sections.map((section) => (
        <section key={section.kind} className="bl-int-group" aria-labelledby={`bl-int-${section.kind}`}>
          <header>
            <h2 id={`bl-int-${section.kind}`}>{section.title}</h2>
            <p>{section.blurb}</p>
          </header>
          <div className="bl-int-grid">
            {section.providers.map((provider) => {
              const count = countByType.get(provider.type) ?? 0;
              const isOpen = connecting === provider.type;
              return (
                <article key={provider.type} className={`bl-int-tile${isOpen ? " is-open" : ""}`} style={{ "--brand": provider.color } as CSSProperties}>
                  <div className="bl-int-tile-head">
                    <ProviderMark provider={provider} size={isOpen ? 48 : 64} />
                    {count > 0 && <span className="bl-int-state">Connected{count > 1 ? ` · ${count}` : ""}</span>}
                  </div>
                  <div className="bl-int-tile-copy">
                    <strong>{provider.name}</strong>
                    <p>{provider.blurb}</p>
                  </div>
                  {isOpen ? (
                    <ConnectForm
                      provider={provider}
                      workspace={workspace}
                      oauthApp={provider.oauth ? oauthApps.data?.find((app) => app.type === provider.type) : undefined}
                      onConnected={onConnected}
                      onCancel={() => setConnecting(null)}
                    />
                  ) : (
                    <button type="button" className="bl-int-connect" aria-label={`${count > 0 ? "Add another" : "Connect"} ${provider.name}`} onClick={() => setConnecting(provider.type)}>
                      {count > 0 ? "Add another" : "Connect"}<span aria-hidden="true">→</span>
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </main>
  );
}
