import type { Schemas } from "@backline/types";

import { apiFetch } from "../../lib/api-client";

export type AssistantState = Schemas["AssistantStateOut"];
export type AssistantMessage = Schemas["AssistantMessageOut"];
export type AssistantAction = Schemas["AssistantActionOut"];
export type AssistantEngine = AssistantMessage["engine"];
export type AssistantModel = AssistantState["model"];

export const MODELS: { id: AssistantModel; name: string }[] = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5 (most capable)" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (lower cost)" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5 (lowest cost)" },
];

const base = (workspaceId: string) => `/api/v1/workspaces/${workspaceId}/assistant`;

export function getAssistant(workspaceId: string): Promise<AssistantState> {
  return apiFetch<AssistantState>(base(workspaceId));
}

export function sendMessage(workspaceId: string, text: string, engine: AssistantEngine): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/messages`, { method: "POST", body: JSON.stringify({ text, engine }) });
}

export function cancelAnswer(workspaceId: string): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/cancel`, { method: "POST" });
}

export function clearChat(workspaceId: string): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/messages`, { method: "DELETE" });
}

export function decideAction(workspaceId: string, messageId: string, actionId: string, decision: "approve" | "dismiss"): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/messages/${messageId}/actions/${actionId}`, { method: "POST", body: JSON.stringify({ decision }) });
}

export function saveApiKey(workspaceId: string, apiKey: string, model: AssistantModel): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/api-key`, { method: "PUT", body: JSON.stringify({ api_key: apiKey, model }) });
}

export function saveModel(workspaceId: string, model: AssistantModel): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/model`, { method: "PUT", body: JSON.stringify({ model }) });
}

export function removeApiKey(workspaceId: string): Promise<void> {
  return apiFetch<void>(`${base(workspaceId)}/api-key`, { method: "DELETE" });
}

export function getConnectorScript(workspaceId: string): Promise<Schemas["ConnectorScriptOut"]> {
  return apiFetch<Schemas["ConnectorScriptOut"]>(`${base(workspaceId)}/connector-script`);
}
