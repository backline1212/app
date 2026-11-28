import { useState } from "react";

import type { Provider } from "../providers";

// The icon each provider publishes for its own site. Requested without a referrer, so the
// icon service is not told which workspace or page asked (TDR-0242).
function siteIconUrl(domain: string) {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
}

/** A provider's logo on a white tile (so dark logos stay visible in the dark theme), or
 * its initial on the brand colour when there is no image to show. */
export function ProviderMark({ provider, size = 28 }: { provider: Provider; size?: number }) {
  const src = provider.logo ?? (provider.domain ? siteIconUrl(provider.domain) : undefined);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src && failedSrc !== src) {
    return (
      <span className="bl-int-mark" style={{ width: size, height: size }}>
        <img src={src} alt="" className="bl-int-logo" referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} />
      </span>
    );
  }
  return (
    <span className="bl-connector-id" style={{ background: provider.color, width: size, height: size }} aria-hidden="true">
      {provider.name[0]}
    </span>
  );
}
