"use client";

import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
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
      <label className="block">Lead name <input name="name" className={field} required maxLength={160} /></label>
      <label className="block">Contact email (optional) <input name="email" type="email" className={field} maxLength={254} /></label>
      <button type="submit" className={button} disabled={!hydrated || busy}>{busy ? "Saving…" : "Save lead"}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
};

export const LeadForms = ({ initial }: { initial: LeadView }) => {
  const [lead, setLead] = useState(initial);
  const [busy, setBusy] = useState(false);
  const locked = !useHydrated() || busy;
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const pending = useRef<{ key: string; id: string } | null>(null);
  const mutate = async (command: Command, success: string) => {
    if (busy) return;
    const key = JSON.stringify([lead.version, command]);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setMessage(undefined);
    try {
      setLead(await requestLead(`/api/operator-pilot/${lead.id}`, "PATCH", {
        ...command, version: lead.version, requestId: pending.current.id,
      }));
      pending.current = null;
      setMessage({ error: false, text: success });
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : "Could not save. Check the record before retrying." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {message && <p role={message.error ? "alert" : "status"}>
        {message.text} {message.error && <a href={`/dashboard/operator-pilot/${lead.id}`} className="underline">Reload lead</a>}
      </p>}
      <section className={section} aria-labelledby="assessment">
        <h2 id="assessment" className="text-xl font-semibold">Assessment</h2>
        <p>{lead.assessment ? `Score ${lead.assessment.score} · Suggested route: ${lead.assessment.route}` : "Unscored"}</p>
        <form method="post" className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const score = value(form, "score").trim();
          if (!score) return;
          void mutate({ kind: "assess", score: Number(score), reason: value(form, "reason") }, "Assessment saved.");
        }}>
          <label className="block">Score (0–100)
            <input name="score" type="number" min={0} max={100} step={1} required className={field} defaultValue={lead.assessment?.score ?? ""} />
          </label>
          <label className="block">Reason or next question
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
          <form key={lead.draft?.id ?? "draft"} method="post" className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void mutate({ kind: "draft", subject: value(form, "subject"), body: value(form, "body") }, "Draft revision saved for review.");
          }}>
            <label className="block">Subject <input required name="subject" maxLength={160} className={field} defaultValue={lead.draft?.subject} /></label>
            <label className="block">Message <textarea required name="body" maxLength={4000} rows={6} className={field} defaultValue={lead.draft?.body} /></label>
            <button type="submit" className={button} disabled={locked}>Save draft revision</button>
          </form>
        </>}
      </section>
      <section className={section} aria-labelledby="history">
        <h2 id="history" className="text-xl font-semibold">Audit history <span className="text-sm font-normal">(UTC)</span></h2>
        <ol className="list-decimal space-y-3 pl-5">
          <li>Lead created by {lead.created.actor} at <time dateTime={lead.created.at}>{lead.created.at}</time></li>
          {lead.history.map((event, i) => {
            const item = event.kind === "assess" ? event.assessment : event.kind === "draft" ? event.draft : event.decision;
            return <li key={i} className="break-words">
              {event.kind === "assess" ? `Score ${event.assessment.score} (${event.assessment.route}): ${event.assessment.reason}`
                : event.kind === "draft" ? `Draft saved: ${event.draft.subject}`
                : decisionLabel(event.decision.outcome)}
              {" · "}{item.actor} · <time dateTime={item.at}>{item.at}</time>
              {event.kind === "draft" && <details>
                <summary>Show saved message and revision ID</summary><p className="whitespace-pre-wrap">{event.draft.body}</p><p>Revision: {event.draft.id}</p>
              </details>}
              {event.kind === "decide" && <p>Reviewed revision: {event.decision.draftId}</p>}
            </li>;
          })}
        </ol>
      </section>
    </div>
  );
};
