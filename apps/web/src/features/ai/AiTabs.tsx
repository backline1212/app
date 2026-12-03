import { Link, useLocation } from "react-router-dom";

const TABS = [
  { path: "ai", label: "Overview" },
  { path: "keys", label: "API keys" },
];

/** AI and API keys are one place in the settings menu (TDR-0252). The MCP connection
 *  steps are a section of the overview (TDR-0254). */
export function AiTabs({ workspaceSlug }: { workspaceSlug: string }) {
  const { pathname } = useLocation();
  const base = `/w/${workspaceSlug}`;
  return (
    <nav className="bl-ai-tabs" aria-label="AI">
      {TABS.map((tab) => {
        const active = pathname.startsWith(`${base}/${tab.path}`);
        return <Link key={tab.path} to={`${base}/${tab.path}`} aria-current={active ? "page" : undefined}>{tab.label}</Link>;
      })}
    </nav>
  );
}
