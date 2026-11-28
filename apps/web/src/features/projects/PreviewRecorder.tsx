import { type RefObject, useEffect, useRef, useState } from "react";
import { formatDuration, MAX_RECORDING_SECONDS, recordingSupported, startRecording, type RecordingHandle, type RecordingKind } from "../../lib/screen-recorder";

/** Records for a comment written inside the preview frame, which the browser doesn't let
 * record by itself (TDR-0257). The frame only asks: nothing starts until Start is pressed
 * here, and the file goes back to that frame alone. */
export function PreviewRecorder({ frameRef, originOf }: {
  frameRef: RefObject<HTMLIFrameElement>;
  originOf: (frame: HTMLIFrameElement | null) => string;
}) {
  const [asked, setAsked] = useState<RecordingKind | null>(null);
  const [phase, setPhase] = useState<"waiting" | "starting" | "recording">("waiting");
  const [elapsed, setElapsed] = useState(0);
  const [problem, setProblem] = useState("");
  const request = useRef<{ id: string; kind: RecordingKind; frame: Window; origin: string } | null>(null);
  const handle = useRef<RecordingHandle | null>(null);
  const shownPage = useRef<string | null>(null);
  const originOfRef = useRef(originOf);
  originOfRef.current = originOf;

  function reset() {
    request.current = null;
    handle.current = null;
    setAsked(null);
    setPhase("waiting");
    setProblem("");
  }

  function reply(result: { file?: File | null; error?: string }) {
    const current = request.current;
    if (current) current.frame.postMessage({ type: "backline:record-result", requestId: current.id, ...result }, current.origin);
  }

  function drop() {
    handle.current?.cancel();
    reset();
  }

  function dismiss() {
    reply({ file: null });
    drop();
  }

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== originOfRef.current(frameRef.current)) return;
      const data = event.data;
      // A different page in the frame means the comment that asked is gone. The same
      // page announcing itself again leaves the request alone.
      if (data?.type === "backline:page-registered") {
        const moved = shownPage.current !== null && shownPage.current !== data.pageId;
        shownPage.current = String(data.pageId);
        if (moved && request.current) dismiss();
        return;
      }
      if (typeof data?.requestId !== "string") return;
      if (data.type === "backline:record-cancel") { if (request.current?.id === data.requestId) drop(); return; }
      if (data.type !== "backline:record-request" || (data.kind !== "screen" && data.kind !== "voice")) return;
      const kind: RecordingKind = data.kind;
      const answer = { requestId: data.requestId };
      if (request.current || !recordingSupported(kind)) {
        frame.postMessage({ type: "backline:record-result", ...answer, error: request.current ? "A recording is already waiting or running." : "This browser can't record here." }, event.origin);
        return;
      }
      request.current = { id: data.requestId, kind, frame, origin: event.origin };
      setAsked(kind);
      setPhase("waiting");
      setProblem("");
      frame.postMessage({ type: "backline:record-accepted", ...answer }, event.origin);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // dismiss() and drop() only touch refs and state setters, so the first copies stay correct.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameRef]);

  useEffect(() => () => { handle.current?.cancel(); }, []);
  useEffect(() => {
    if (phase !== "recording") return;
    const timer = window.setInterval(() => setElapsed(handle.current?.elapsedSeconds() ?? 0), 500);
    return () => window.clearInterval(timer);
  }, [phase]);

  async function start() {
    const current = request.current;
    if (!current) return;
    setPhase("starting");
    setProblem("");
    let recording: RecordingHandle;
    try {
      recording = await startRecording(current.kind, true);
    } catch (error) {
      if (request.current !== current) return;
      setPhase("waiting");
      setProblem(error instanceof Error ? error.message : "Recording could not start.");
      return;
    }
    // Cancelled while the browser was asking what to share.
    if (request.current !== current) { recording.cancel(); return; }
    handle.current = recording;
    setElapsed(0);
    setPhase("recording");
    const file = await recording.done;
    if (request.current !== current) return;
    reply({ file });
    reset();
  }

  if (!asked) return null;
  const recording = phase === "recording";
  const what = asked === "screen" ? "your screen" : "a voice note";
  return <div className={`bl-preview-rec${recording ? " is-recording" : ""}`} role="group" aria-label="Record for this comment">
    <i aria-hidden="true" />
    <span role="status">
      <strong>{recording ? `Recording ${what} · ${formatDuration(elapsed)} / ${formatDuration(MAX_RECORDING_SECONDS)}` : `Record ${what} for this comment`}</strong>
      <small>{problem || (recording ? "Stop to attach it to the comment." : phase === "starting" ? "Answer the browser's prompt." : "It is attached to the comment on this website.")}</small>
    </span>
    <button type="button" className="bl-quiet" onClick={dismiss}>{recording ? "Discard" : "Cancel"}</button>
    {recording
      ? <button type="button" className="bl-button" onClick={() => handle.current?.stop()}>Stop and attach</button>
      : <button type="button" className="bl-button" disabled={phase === "starting"} onClick={() => void start()}>Start recording</button>}
  </div>;
}
