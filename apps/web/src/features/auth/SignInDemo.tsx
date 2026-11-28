import { useEffect, useState } from "react";

import "../../styles/signin-demo.css";

const NOTE = "This still says Annual after I switch to monthly.";
// How long each step stays: waiting, pointing, pinned, typing, posted, picked up, fixed.
const STEPS = [900, 900, 700, 2300, 1300, 1700, 3200] as const;
const LAST = STEPS.length - 1;
const PLANS = [
  { name: "Basic", price: 12, note: "For one person" },
  { name: "Growth", price: 29, note: "For small teams" },
  { name: "Scale", price: 79, note: "For larger teams" },
];

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The comment being typed, a letter at a time. */
function Typing() {
  const [length, setLength] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setLength((now) => Math.min(NOTE.length, now + 1)), 32);
    return () => window.clearInterval(timer);
  }, []);
  return <p>{NOTE.slice(0, length)}</p>;
}

/**
 * The right side of the sign-in page: one comment going from pin to fix on a believable
 * page, played on a loop (TDR-0250). The people in it are shown by role, never by an
 * invented name. It is decoration, so it is hidden from screen readers; the pause
 * button stops it, and reduced motion shows the finished state.
 */
export function SignInDemo() {
  const [still] = useState(reducedMotion);
  const [step, setStep] = useState(still ? LAST : 0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (still || paused) return;
    const timer = window.setTimeout(() => setStep((now) => (now + 1) % STEPS.length), STEPS[step]);
    return () => window.clearTimeout(timer);
  }, [step, paused, still]);

  const posted = step >= 4;
  const fixed = step === LAST;
  const status = fixed ? { key: "done", label: "Resolved" } : step === 5 ? { key: "doing", label: "In progress" } : { key: "new", label: "Not started" };

  return (
    <>
      <div className={`sid-window${paused ? " is-paused" : ""}`} data-step={step} aria-hidden="true">
        <div className="sid-bar"><i /><i /><i /><span>your-site.com/pricing</span></div>
        <div className="sid-body">
          <div className="sid-site">
            <div className="sid-nav"><b><i />Your site</b><span>Product</span><span className="is-on">Pricing</span><span>Docs</span><em>Start free</em></div>
            <div className="sid-hero">
              <h4>Simple pricing</h4>
              <p>Change or cancel your plan whenever you like.</p>
              <div className="sid-toggle">
                <span className={fixed ? "is-on" : undefined}>Monthly</span>
                <span className={fixed ? undefined : "is-on"}>Annual</span>
                {step >= 2 && <b className={`sid-pin${fixed ? " is-fixed" : ""}`}>1</b>}
                <span className={`sid-cursor${step === 0 ? " is-away" : ""}`}>
                  <svg width="18" height="18" viewBox="0 0 24 24"><path d="M5 3l14 8-6 1.5 3.5 6.5-3 1.5L10 14l-5 4z" fill="#0B0B0B" stroke="#fff" strokeWidth="1.5" /></svg>
                  <b>Client</b>
                </span>
              </div>
            </div>
            <div className="sid-plans">
              {PLANS.map((plan) => (
                <div key={plan.name} className={`sid-plan${plan.name === "Growth" ? " is-best" : ""}`}>
                  <small>{plan.name}</small>
                  <strong>${plan.price}<span>/mo</span></strong>
                  <p>{plan.note}</p>
                  <em>Choose {plan.name}</em>
                </div>
              ))}
            </div>
            {step === 3 && <div className="sid-composer"><span className="sid-who is-client">C</span><Typing /><em>Post</em></div>}
          </div>
          <div className="sid-list">
            <header><b>Comments</b><span>{posted ? 1 : 0}</span></header>
            {posted ? (
              <>
                <div className="sid-ticket">
                  <span className={`sid-status is-${status.key}`}><i />{status.label}</span>
                  <p>{NOTE}</p>
                  <div><span>#1</span><span>Client</span><span>Chrome · 1440 px</span></div>
                </div>
                {step >= 5 && <div className="sid-reply"><span className="sid-who is-you">Y</span><p><b>You</b>{fixed ? "Fixed. Have another look." : "On it."}</p></div>}
              </>
            ) : <div className="sid-waiting"><i /><i /></div>}
          </div>
        </div>
      </div>
      {!still && (
        <button type="button" className="sid-pause" aria-pressed={paused} onClick={() => setPaused((now) => !now)}>
          {paused ? "Play the preview" : "Pause the preview"}
        </button>
      )}
    </>
  );
}
