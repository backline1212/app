import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Schemas } from "@backline/types";
import { useRef } from "react";

import { ApiError } from "../../lib/api-client";
import type { LaunchProjectKind } from "../../lib/launch-project-types";
import { invalidateProjectMutation } from "../../lib/query-keys";
import { uploadAsset } from "../assets/api";
import { fileCover } from "../assets/file-cover";
import * as api from "./api";
import { detectEnvironment, isReviewUrl, nameFromUrl, projectFilesError } from "./project-defaults";

export type QuickProjectInput =
  | { kind: "website"; url: string }
  | { kind: Exclude<LaunchProjectKind, "website">; files: File[] };

interface Draft {
  input: QuickProjectInput;
  request?: Schemas["ProjectCreate"];
  project?: api.ProjectOut;
  uploaded: Set<File>;
}

const sameInput = (a: QuickProjectInput, b: QuickProjectInput) =>
  a === b || (a.kind === "website" && b.kind === "website" && a.url === b.url);

async function prepare(workspaceId: string, input: QuickProjectInput): Promise<Schemas["ProjectCreate"]> {
  const shared = { variant: null, client_id: null, new_client: null, visibility: "workspace" as const, default_role: "editor" as const, members: [], client_request_id: crypto.randomUUID() };
  if (input.kind !== "website") {
    const problem = projectFilesError(input.kind, input.files);
    if (problem) throw new Error(problem);
    const name = input.files[0]?.name.replace(/\.[^.]+$/, "").slice(0, 200) || "New project";
    return { ...shared, name, target_origin: "", project_type: input.kind, environment: "live" };
  }
  let url = input.url.trim();
  if (!isReviewUrl(url)) throw new Error("Enter a website address, such as client-site.com.");
  // The same check the New project dialog runs: it picks how clients open the site, and
  // switches to http:// when the site does not answer on https. A failed check blocks nothing.
  const check = await api.checkProjectUrl(workspaceId, url).catch(() => null);
  if (check && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && check.url.startsWith("http://")) url = check.url;
  const mode = check?.status === "ok" ? "preview" : check?.status === "sign_in" || check?.status === "blocked" ? "extension" : "ask";
  return { ...shared, name: nameFromUrl(url) || "New project", target_origin: url, project_type: "website", environment: detectEnvironment(url), client_review_mode: mode };
}

/** Creates a project straight from an address or files, with no dialog (TDR-0246).
 * Client, access and the other details keep their defaults and can be changed later. */
export function useQuickProject(workspaceId: string) {
  const cache = useQueryClient();
  const draft = useRef<Draft | null>(null);
  const mutation = useMutation({
    mutationFn: async (input: QuickProjectInput) => {
      if (!draft.current || !sameInput(draft.current.input, input)) draft.current = { input, uploaded: new Set() };
      const current = draft.current;
      current.request ??= await prepare(workspaceId, input);
      try {
        current.project ??= await api.createProject(workspaceId, current.request.name, current.request.target_origin ?? "", current.request);
      } catch (error) {
        // A refusal means nothing was saved. Anything else may have been, so a retry
        // sends the same request id again.
        if (error instanceof ApiError && [400, 402, 403, 404, 413, 422].includes(error.status)) draft.current = null;
        throw error;
      }
      if (input.kind !== "website") {
        for (const file of input.files) {
          if (current.uploaded.has(file)) continue;
          const asset = await uploadAsset(current.project.id, file);
          current.uploaded.add(file);
          // The first file is the card's cover, set now so the card never shows a sketch.
          // Without it, opening the project sets one.
          if (file === input.files[0]) {
            const cover = await fileCover(input.kind, file);
            if (cover) await api.offerProjectPicture(current.project.id, cover, asset.id).catch(() => undefined);
          }
        }
      }
      return current.project;
    },
    onSuccess: () => { draft.current = null; },
    // Runs even if the row that started it has been closed.
    onSettled: () => invalidateProjectMutation(cache, workspaceId),
  });
  return {
    create: (input: QuickProjectInput) => { if (!mutation.isPending) mutation.mutate(input); },
    retry: () => { if (!mutation.isPending && mutation.variables) mutation.mutate(mutation.variables); },
    pending: mutation.isPending,
    error: mutation.error,
    /** Set when the project was saved but its files did not all upload. */
    unfinished: mutation.error ? draft.current?.project : undefined,
  };
}
