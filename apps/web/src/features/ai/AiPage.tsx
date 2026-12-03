import { useEffect } from "react";
import { useLocation, useOutletContext } from "react-router-dom";

import { useDocumentTitle } from "../../lib/use-document-title";
import { AssistantSetup } from "../assistant/AssistantSetup";
import { McpConnections } from "../mcp/McpConnections";
import type { WorkspaceOut } from "../workspaces/api";
import { AiTabs } from "./AiTabs";

export function AiPage() {
  const { workspace } = useOutletContext<{ workspace: WorkspaceOut }>();
  useDocumentTitle([workspace.name, "AI"]);
  const { hash } = useLocation();
  // Links to "#connect" (old MCP links, the project panel) land on that section.
  useEffect(() => {
    if (hash === "#connect") document.getElementById("connect")?.scrollIntoView({ block: "start" });
  }, [hash]);

  return (
    <main className="bl-wrap bl-ai">
      <header className="bl-head">
        <div>
          <h1>AI</h1>
          <p>
            Backline AI works with your own assistant: Claude on your computer, or your Claude API key. Open it with
            the Backline AI button. It looks up your tickets and screenshots, and changes nothing until you approve it.
          </p>
        </div>
      </header>
      <AiTabs workspaceSlug={workspace.slug} />

      <AssistantSetup workspace={workspace} />

      <McpConnections workspace={workspace} />
    </main>
  );
}
