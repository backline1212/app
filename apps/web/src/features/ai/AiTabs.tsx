import { Link, useLocation } from "react-router-dom";

const TABS = [
  { path: "ai", label: "Overview", also: "usage" },
  { path: "mcp", label: "MCP server" },
  { path: "keys", label: "API keys" },
];

/** AI, the MCP server and API keys are one place in the settings menu (TDR-0252). */
export function AiTabs({ workspaceSlug }: { workspaceSlug: string }) {
  const { pathname } = useLocation();
  const base = `/w/${workspaceSlug}`;
  return (
    <nav className="bl-ai-tabs" aria-label="AI">
      {TABS.map((tab) => {
        const active = [tab.path, tab.also].some((path) => path && pathname.startsWith(`${base}/${path}`));
        return <Link key={tab.path} to={`${base}/${tab.path}`} aria-current={active ? "page" : undefined}>{tab.label}</Link>;
      })}
    </nav>
  );
}
