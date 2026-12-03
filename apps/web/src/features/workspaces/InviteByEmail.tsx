import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";

import { useToast } from "../../components/Toast";
import { qk } from "../../lib/query-keys";
import { planLimitUpgrade } from "../billing/api";
import * as workspacesApi from "./api";
import type { WorkspaceMemberRole, WorkspaceOut } from "./api";

/** One email invite, in place on the Joining page (TDR-0250). A new member makes the app
 * reload its data, which remounts this page, so the answer is a toast: it outlasts that. */
export function InviteByEmail({ workspace }: { workspace: WorkspaceOut }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceMemberRole>("member");
  const invite = useMutation({
    mutationFn: () => workspacesApi.inviteMember(workspace.id, email.trim(), role),
    onSuccess: (member) => {
      setEmail("");
      if (member.invite_email_sent === false) toast(`${member.email} was added, but the invitation email couldn't be sent. Use Resend invite on their profile.`, "error");
      else toast(`Invite sent to ${member.email}.`, "success");
      void queryClient.invalidateQueries({ queryKey: qk.members(workspace.id) });
      void queryClient.invalidateQueries({ queryKey: qk.accessMatrix(workspace.id) });
    },
  });
  const upgrade = planLimitUpgrade(invite.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (email.trim() && !invite.isPending) invite.mutate();
  }

  return (
    <>
      <form className="ws-invite" onSubmit={submit}>
        <input className="bl-input" type="email" required aria-label="Teammate's email" placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} />
        <select className="bl-input" aria-label="Workspace role" value={role} onChange={(event) => setRole(event.target.value as WorkspaceMemberRole)}>
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <button type="submit" className="bl-button mint" disabled={!email.trim() || invite.isPending}>{invite.isPending ? "Sending…" : "Invite"}</button>
      </form>
      {invite.error && <p className="bl-error" role="alert">{invite.error.message}{upgrade && <> <Link to={`/w/${workspace.slug}/billing?upgrade=${upgrade}`}>See plans</Link></>}</p>}
    </>
  );
}
