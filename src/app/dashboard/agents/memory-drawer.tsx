"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Brain, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";

/** What GET /api/agents/[name]/memory answered, as the drawer shows it. */
export type MemoryViewState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "off" }
  | {
      kind: "ready";
      observations: string | null;
      updatedAt: number | null;
      reflections: number;
      tokensObserved: number;
      workingMemory: string | null;
    };

const numberOr = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const textOrNull = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

/** Turns the route's answer into what the drawer shows; anything unexpected is an error. */
export const parseMemoryView = (body: unknown): MemoryViewState => {
  if (!body || typeof body !== "object") return { kind: "error" };
  const view = body as Record<string, unknown>;
  if (view.enabled === false) return { kind: "off" };
  if (view.enabled !== true) return { kind: "error" };
  const updatedAt = numberOr(view.updatedAt, 0);
  return {
    kind: "ready",
    observations: textOrNull(view.observations),
    updatedAt: updatedAt > 0 ? updatedAt : null,
    reflections: numberOr(view.reflections, 0),
    tokensObserved: numberOr(view.tokensObserved, 0),
    workingMemory: textOrNull(view.workingMemory),
  };
};

const formatUpdated = (at: number) =>
  new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export const MemoryBody = ({ state, agentLabel }: { state: MemoryViewState; agentLabel: string }) => {
  switch (state.kind) {
    case "loading":
      return <p className="text-sm text-slate-500">Loading what {agentLabel} remembers…</p>;
    case "error":
      return (
        <p role="alert" className="text-sm text-red-700">
          {agentLabel}&apos;s memory couldn&apos;t be read right now. Try Refresh in a moment.
        </p>
      );
    case "off":
      return (
        <p className="text-sm text-slate-600">
          Agent memory is off for this app, so {agentLabel} works only from the
          conversation on screen.
        </p>
      );
    case "ready":
      return (
        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Notes from your conversations
            </h3>
            {state.observations ? (
              <>
                <p className="text-xs text-slate-500">
                  {state.updatedAt ? `Updated ${formatUpdated(state.updatedAt)}. ` : ""}
                  {state.reflections > 0
                    ? `Condensed ${state.reflections} ${state.reflections === 1 ? "time" : "times"} so far.`
                    : ""}
                </p>
                <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-sm leading-relaxed whitespace-pre-wrap text-slate-800">
                    {state.observations}
                  </p>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-600">
                No notes yet. {agentLabel} writes notes once your conversation grows
                long enough, about 20,000 tokens. Until then it answers from the
                conversation itself.
              </p>
            )}
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Working memory
            </h3>
            {state.workingMemory ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm whitespace-pre-wrap text-slate-800">{state.workingMemory}</p>
              </div>
            ) : (
              <p className="text-sm text-slate-600">Nothing saved here yet.</p>
            )}
          </section>
          <p className="text-xs text-slate-500">
            This is a read-only view. Editing and deleting notes come in a later update.
          </p>
        </div>
      );
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** The "What I know" button and the drawer it opens: a read-only view of one agent's memory. */
export const MemoryDrawer = ({ url, agentLabel }: { url: string; agentLabel: string }) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<MemoryViewState>({ kind: "loading" });
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setState({ kind: "loading" });
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        setState(response.ok ? parseMemoryView(await response.json()) : { kind: "error" });
      } catch {
        if (!controller.signal.aborted) setState({ kind: "error" });
      }
    })();
    return () => controller.abort();
  }, [open, url, reloadCount]);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="text-slate-600"
      >
        <Brain />
        What I know
      </Button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          // A click on the backdrop lands on the dialog element itself.
          if (event.target === event.currentTarget) setOpen(false);
        }}
        className="fixed inset-y-0 right-0 left-auto m-0 h-full max-h-none w-full max-w-md border-l border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/30"
      >
        <div className="flex h-full flex-col">
          <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <h2 id={titleId} className="text-base font-semibold text-slate-900">
              What {agentLabel} knows
            </h2>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => setReloadCount((count) => count + 1)}
                disabled={state.kind === "loading"}
                focusableWhenDisabled
              >
                <RefreshCw />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                title="Close (Esc)"
                onClick={() => setOpen(false)}
              >
                <X />
              </Button>
            </div>
          </header>
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <MemoryBody state={state} agentLabel={agentLabel} />
          </div>
        </div>
      </dialog>
    </>
  );
};
