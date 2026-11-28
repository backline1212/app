import type { Provider } from "../providers";
import { ProviderMark } from "./ProviderMark";

/** A picture of where feedback ends up once connected. Grey bars stand in for text, so
 * it never shows made-up comments or names. */
export function ConnectPreview({ provider }: { provider: Provider }) {
  const posts = provider.kind === "notifier";
  return (
    <aside className="bl-int-preview">
      <p className="bl-int-preview-label">What your team gets</p>
      <div className="bl-int-shot" aria-hidden="true">
        <div className="bl-int-shot-bar">
          <ProviderMark provider={provider} size={26} />
          <strong>{provider.name}</strong>
          <em>{posts ? "your channel" : `your ${provider.destinationNoun ?? "project"}`}</em>
        </div>
        <div className="bl-int-shot-body">
          <span className="bl-int-shot-from">B</span>
          <div>
            <b>{posts ? "Backline" : "From Backline"}</b>
            <i style={{ width: "78%" }} />
            <i style={{ width: "54%" }} />
            <div className="bl-int-shot-page">
              <u />
              <u />
              <span>1</span>
            </div>
            <div className="bl-int-shot-tags"><s /><s /></div>
          </div>
        </div>
      </div>
      <p>{provider.blurb}</p>
    </aside>
  );
}
