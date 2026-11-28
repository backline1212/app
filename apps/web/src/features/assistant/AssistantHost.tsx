import { useAssistantStore } from "../../stores/assistantStore";
import type { WorkspaceOut } from "../workspaces/api";
import { AssistantPanel } from "./AssistantPanel";

/** Shows the panel in whichever layout is on screen. */
export function AssistantHost({ workspace }: { workspace: WorkspaceOut }) {
  const open = useAssistantStore((state) => state.open);
  const close = useAssistantStore((state) => state.close);
  return open ? <AssistantPanel key={workspace.id} workspace={workspace} onClose={close} /> : null;
}
