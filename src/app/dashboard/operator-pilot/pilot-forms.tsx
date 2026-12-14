"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type RefObject } from "react";
import { useRouter } from "next/navigation";
import type { Change, LeadView } from "@/lib/operator-pilot/pilot";

type Command = Change extends infer C ? C extends Change ? Omit<C, "requestId" | "version"> : never : never;
const field = "w-full rounded border border-slate-600 bg-white p-2 text-slate-900 dark:border-slate-400 dark:bg-slate-900 dark:text-white";
const button = "rounded border border-slate-700 bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60 dark:border-slate-300 dark:bg-white dark:text-slate-900";
const section = "space-y-3 rounded-lg border border-slate-500 p-4";
const value = (form: FormData, name: string) => String(form.get(name) ?? "");
const decisionLabel = (outcome: "approved" | "declined") =>
  outcome === "approved" ? "Approved for manual follow-up" : "Declined";

// Until React owns the page, a native submit would put lead details in the URL.
// Controls stay inactive until hydration, and method="post" backs that up.
const noSubscription = () => () => undefined;
const useHydrated = () => useSyncExternalStore(noSubscription, () => true, () => false);

// A button that is disabled while saving, or removed by the result, drops focus to the page.
// Focus then goes to the message that says what happened.
const useFocusWhenLost = (target: RefObject<HTMLElement | null>, shown: unknown) => {
  useEffect(() => {
    const active = document.activeElement;
    if (shown && (!active || active === document.body || active.matches(":disabled"))) target.current?.focus();
  }, [target, shown]);
};

const requestLead = async (url: string, method: "POST" | "PATCH", payload: object): Promise<LeadView> => {
  const response = await fetch(url, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    cache: "no-store",
  });
  // A proxy or sign-in page can answer with HTML; never show the operator a parse error.
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw Error(typeof data?.error === "string" ? data.error : "Could not save. Check the record before retrying.");
  }
  return data;
};

export const NewLeadForm = () => {
  const router = useRouter();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<{ key: string; id: string } | null>(null);
  const errorNote = useRef<HTMLParagraphElement>(null);
  useFocusWhenLost(errorNote, error);
  const handle = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const input = { name: value(form, "name"), email: value(form, "email").trim() || undefined };
    const key = JSON.stringify(input);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      const lead = await requestLead("/api/operator-pilot", "POST", { ...input, id: pending.current.id });
      router.push(`/dashboard/operator-pilot/${lead.id}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save. Check recent leads before trying again.");
      setBusy(false);
    }
  };
  return (
    <form method="post" onSubmit={handle} className={section}>
      <label className="block">Lead name<span aria-hidden="true"> (required)</span> <input name="name" className={field} required maxLength={160} /></label>
      <label className="block">Contact email (optional) <input name="email" type="email" className={field} maxLength={254} /></label>
      <button type="submit" className={button} disabled={!hydrated || busy}>{busy ? "Saving…" : "Save lead"}</button>
      {error && <p role="alert" ref={errorNote} tabIndex={-1}>{error}</p>}
    </form>
  );
};

type Notice = { error: boolean; text: string; reload?: boolean };
// The request was recorded either way, so the lead on screen is current: no reload needed.
const suggestionNotice = ({ suggestion }: LeadView): Notice => suggestion?.state === "ready"
  ? { error: false, text: "Suggestion ready below. Review and edit it before saving. Nothing is saved as a draft or sent yet." }
  : {
    error: true,
    text: suggestion?.state === "failed"
      ? "The model did not return a usable draft. Ask again or write the draft yourself."
      : "The suggestion did not finish. Ask again in a minute or write the draft yourself.",
  };

// What the draft form was last filled from. It changes only when a new suggestion arrives
// or a draft is saved, so a failed request or a new score never discards unsaved edits.
type Seed = { key: string; subject?: string; body?: string; suggestionId?: string };
const seedOf = ({ suggestion, draft }: LeadView): Seed => suggestion?.state === "ready"
  ? { key: suggestion.id, subject: suggestion.subject, body: suggestion.body, suggestionId: suggestion.id }
  : { key: draft?.id ?? "draft", subject: draft?.subject, body: draft?.body };

export const LeadForms = ({ initial, aiDraft = false }: { initial: LeadView; aiDraft?: boolean }) => {
  const [lead, setLead] = useState(initial);
  const [seed, setSeed] = useState(() => seedOf(initial));
  const [busy, setBusy] = useState(false);
  const locked = !useHydrated() || busy;
  const [message, setMessage] = useState<Notice>();
  const notice = useRef<HTMLParagraphElement>(null);
  useFocusWhenLost(notice, message);
  const pending = useRef<{ key: string; id: string } | null>(null);
  // State updates land after the handler returns, so a ref stops a second click in the same tick.
  const inFlight = useRef(false);
  const mutate = async (command: Command, success: string | ((next: LeadView) => Notice), progress?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const key = JSON.stringify([lead.version, command]);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setMessage(progress ? { error: false, text: progress } : undefined);
    try {
      const next = await requestLead(`/api/operator-pilot/${lead.id}`, "PATCH", {
        ...command, version: lead.version, requestId: pending.current.id,
      });
      setLead(next);
      if (command.kind === "draft" || (next.suggestion?.state === "ready" && next.suggestion.id !== seed.suggestionId)) {
        setSeed(seedOf(next));
      }
      pending.current = null;
      setMessage(typeof success === "string" ? { error: false, text: success } : success(next));
    } catch (error) {
      setMessage({
        error: true, reload: true,
        text: error instanceof Error ? error.message : "Could not save. Check the record before retrying.",
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  // The form holds a suggestion only while that suggestion is still the current one.
  const suggested = lead.suggestion?.state === "ready" && lead.suggestion.id === seed.suggestionId ? lead.suggestion : null;

  return (
    <div className="space-y-5">
      {message && <p role={message.error ? "alert" : "status"} ref={notice} tabIndex={-1}>
        {message.text} {message.reload && <a href={`/dashboard/operator-pilot/${lead.id}`} className="inline-block py-1 underline">Reload lead</a>}
      </p>}
      <section className={section} aria-labelledby="assessment">
        <h2 id="assessment" className="text-xl font-semibold">Assessment</h2>
        <p>{lead.assessment ? `Score ${lead.assessment.score} · Suggested route: ${lead.assessment.route}` : "Unscored"}</p>
        <form method="post" className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const score = value(form, "score").trim();
          if (!score) return;
          void mutate({ kind: "assess", score: Number(score), reason: value(form, "reason") }, lead.decision
            ? "Assessment saved. The earlier decision no longer applies, so the saved draft is awaiting review again."
            : "Assessment saved.");
        }}>
          <label className="block">Score (0–100)<span aria-hidden="true"> (required)</span>
            <input name="score" type="number" min={0} max={100} step={1} required className={field} defaultValue={lead.assessment?.score ?? ""} />
          </label>
          <label className="block">Reason or next question<span aria-hidden="true"> (required)</span>
            <textarea name="reason" required maxLength={500} className={field} defaultValue={lead.assessment?.reason ?? ""} />
          </label>
          <button type="submit" className={button} disabled={locked}>Save assessment</button>
        </form>
      </section>
      <section className={section} aria-labelledby="follow-up">
        <h2 id="follow-up" className="text-xl font-semibold">Follow-up draft</h2>
        {!lead.assessment ? <p>Save an assessment before preparing a draft.</p> : <>
          {lead.draft && <div className="space-y-3 break-words rounded border border-slate-500 p-3">
            <h3 className="font-semibold">Saved revision: {lead.draft.subject}</h3>
            <p className="whitespace-pre-wrap">{lead.draft.body}</p>
            <p className="font-medium">{lead.decision ? decisionLabel(lead.decision.outcome) : "Awaiting review"}</p>
            {!lead.decision && <div className="flex flex-wrap gap-2">
              <button className={button} type="button" disabled={locked}
                onClick={() => lead.draft && void mutate({ kind: "decide", draftId: lead.draft.id, outcome: "approved" }, "Draft approved. Nothing was sent.")}>
                Approve saved draft for manual follow-up
              </button>
              <button className={button} type="button" disabled={locked}
                onClick={() => lead.draft && void mutate({ kind: "decide", draftId: lead.draft.id, outcome: "declined" }, "Draft declined.")}>
                Decline saved draft
              </button>
            </div>}
          </div>}
          {aiDraft && <div className="space-y-2">
            <button className={button} type="button" disabled={locked}
              onClick={() => void mutate({ kind: "suggest" }, suggestionNotice, "Asking the model for a draft. This can take up to 30 seconds.")}>
              Suggest a draft with AI
            </button>
            <p className="text-sm">Sends this lead&apos;s name, score and your reason to OpenAI. The contact email is not sent.</p>
            {lead.suggestion?.state === "failed" && <p>
              The last AI suggestion did not produce a usable draft. You can ask again or write the draft yourself.
            </p>}
            {lead.suggestion?.state === "requested" && <p>
              The last AI suggestion has no result yet. <a href={`/dashboard/operator-pilot/${lead.id}`} className="inline-block py-1 underline">Reload lead</a> in
              a moment to check for it before making other changes.
            </p>}
          </div>}
          <form key={seed.key} method="post" className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void mutate({
              kind: "draft", subject: value(form, "subject"), body: value(form, "body"),
              ...(suggested ? { suggestionId: suggested.id } : {}),
            }, "Draft revision saved for review.");
          }}>
            {suggested && <p className="font-medium">
              Suggested by {suggested.modelId}. Edit it, then save it as a draft revision. It is not saved or sent until you do.
            </p>}
            <label className="block">Subject<span aria-hidden="true"> (required)</span> <input required name="subject" maxLength={160} className={field} defaultValue={seed.subject} /></label>
            <label className="block">Message<span aria-hidden="true"> (required)</span> <textarea required name="body" maxLength={4000} rows={6} className={field} defaultValue={seed.body} /></label>
            <button type="submit" className={button} disabled={locked}>Save draft revision</button>
          </form>
        </>}
      </section>
      <section className={section} aria-labelledby="history">
        <h2 id="history" className="text-xl font-semibold">Audit history <span className="text-sm font-normal">(UTC)</span></h2>
        <ol className="list-decimal space-y-3 pl-5">
          <li>Lead created by {lead.created.actor} at <time dateTime={lead.created.at}>{lead.created.at}</time></li>
          {lead.history.map((event, i) => {
            // A model result has no human actor: the Nurture teammate produced it.
            const item = event.kind === "assess" ? event.assessment : event.kind === "draft" ? event.draft
              : event.kind === "decide" ? event.decision : event.kind === "suggest" ? event.suggestion
              : { actor: "Nurture teammate (AI)", at: event.at };
            return <li key={i} className="break-words">
              {event.kind === "assess" ? `Score ${event.assessment.score} (${event.assessment.route}): ${event.assessment.reason}`
                : event.kind === "draft" ? `Draft saved: ${event.draft.subject}`
                : event.kind === "decide" ? decisionLabel(event.decision.outcome)
                : event.kind === "suggest" ? `AI suggestion requested from ${event.suggestion.modelId}`
                : event.outcome === "ready" ? `AI suggestion returned: ${event.subject}` : "AI suggestion returned no usable draft"}
              {" · "}{item.actor} · <time dateTime={item.at}>{item.at}</time>
              {event.kind === "draft" && <details>
                <summary>Show saved message and revision ID<span className="sr-only">{`: ${event.draft.subject}`}</span></summary><p className="whitespace-pre-wrap">{event.draft.body}</p><p>Revision: {event.draft.id}</p>
                {event.draft.basedOn && <p>Started from AI suggestion: {event.draft.basedOn}</p>}
              </details>}
              {event.kind === "decide" && <p>Reviewed revision: {event.decision.draftId}</p>}
              {event.kind === "suggest" && <p>Suggestion: {event.suggestion.id} · Prompt: {event.suggestion.promptVersion}</p>}
              {event.kind === "suggested" && event.outcome === "ready" && <details>
                <summary>Show suggested message and suggestion ID<span className="sr-only">{`: ${event.subject}`}</span></summary><p className="whitespace-pre-wrap">{event.body}</p><p>Suggestion: {event.suggestionId}</p>
              </details>}
            </li>;
          })}
        </ol>
      </section>
    </div>
  );
};
