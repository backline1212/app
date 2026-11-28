// Inside the dashboard's preview this frame belongs to another origin, so the browser
// refuses it the screen and microphone. The widget asks the dashboard to record instead:
// the reviewer starts and stops it there, and the finished file comes back (TDR-0257).
import type { RecordingKind } from "./recorder";

export interface HostRecording {
  /** The recording, null when it was cancelled; rejects with a readable reason. */
  done: Promise<File | null>;
  cancel: () => void;
}

// A dashboard answers at once. Silence means nothing here can record for the frame.
const ANSWER_MS = 1500;
let sequence = 0;

export function requestHostRecording(kind: RecordingKind): Promise<HostRecording | null> {
  const requestId = `rec-${Date.now()}-${++sequence}`;
  return new Promise((answer) => {
    let finish: (file: File | null) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const done = new Promise<File | null>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const stopListening = (): void => window.removeEventListener("message", onMessage);
    const cancel = (): void => {
      stopListening();
      window.parent.postMessage({ type: "backline:record-cancel", requestId }, "*");
      finish(null);
    };
    const silent = window.setTimeout(() => {
      stopListening();
      answer(null);
    }, ANSWER_MS);

    function onMessage(event: MessageEvent): void {
      if (event.source !== window.parent || event.data?.requestId !== requestId) return;
      if (event.data.type === "backline:record-accepted") {
        window.clearTimeout(silent);
        answer({ done, cancel });
        return;
      }
      if (event.data.type !== "backline:record-result") return;
      window.clearTimeout(silent);
      stopListening();
      answer({ done, cancel });
      if (typeof event.data.error === "string") fail(new Error(event.data.error));
      else finish(event.data.file instanceof File ? event.data.file : null);
    }

    window.addEventListener("message", onMessage);
    // The dashboard's origin isn't known here, and the request carries nothing private.
    window.parent.postMessage({ type: "backline:record-request", requestId, kind }, "*");
  });
}
