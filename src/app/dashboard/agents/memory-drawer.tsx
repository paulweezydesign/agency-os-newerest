"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Brain, Pencil, RefreshCw, Trash2, X } from "lucide-react";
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

type NoteField = "preferences" | "decisions" | "contacts" | "constraints";

/** One Client's shared notes, as the drawer lists them. `index` is the note's place in the stored list. */
export type ClientNotes = {
  client: string;
  sections: { field: NoteField; label: string; items: { text: string; index: number }[] }[];
};

/** A change the operator makes from the drawer, as PATCH /api/agents/[name]/memory takes it. */
export type ClientNoteChange =
  | { action: "edit"; client: string; field: NoteField; index: number; expected: string; text: string }
  | { action: "delete"; client: string; field: NoteField; index: number; expected: string }
  | { action: "deleteClient"; client: string };

/** Sends a change; resolves with the error to show, or null once it is saved. */
export type SaveClientNoteChange = (change: ClientNoteChange) => Promise<string | null>;

const NOTE_FIELDS = [
  ["preferences", "Preferences"],
  ["decisions", "Decisions"],
  ["contacts", "Contacts"],
  ["constraints", "Constraints"],
] as const;

/**
 * The shared Client notes in working memory (JSON, keyed by Client), sorted by
 * Client name; null when the text isn't that shape, so the drawer shows it as is.
 */
export const parseClientNotes = (workingMemory: string | null): ClientNotes[] | null => {
  if (!workingMemory) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(workingMemory);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const clients = (parsed as { clients?: unknown }).clients;
  if (clients === undefined || clients === null) return [];
  if (typeof clients !== "object" || Array.isArray(clients)) return null;
  return Object.entries(clients as Record<string, unknown>)
    .map(([client, notes]) => ({
      client,
      sections: NOTE_FIELDS.flatMap(([field, label]) => {
        const value = notes && typeof notes === "object" ? (notes as Record<string, unknown>)[field] : undefined;
        const items = Array.isArray(value)
          ? value.flatMap((item: unknown, index) =>
              typeof item === "string" && item.trim() !== "" ? [{ text: item, index }] : [],
            )
          : [];
        return items.length > 0 ? [{ field, label, items }] : [];
      }),
    }))
    .filter((entry) => entry.sections.length > 0)
    .sort((a, b) => a.client.localeCompare(b.client));
};

/** The longest note the drawer accepts; the server checks it too. */
const NOTE_MAX_CHARS = 500;

/** One note, with Edit and Delete when the operator may change it. */
const NoteItem = ({
  text,
  onSave,
  onDelete,
}: {
  text: string;
  onSave?: (next: string) => Promise<string | null>;
  onDelete?: () => Promise<string | null>;
}) => {
  const inputId = useId();
  const [mode, setMode] = useState<"view" | "edit" | "confirm">("view");
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    const failure = await work();
    setBusy(false);
    if (failure) setError(failure);
    else setMode("view");
  };

  if (mode === "edit" && onSave) {
    const trimmed = draft.trim();
    return (
      <li className="list-none">
        <form
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!trimmed || trimmed === text) return;
            void run(() => onSave(trimmed));
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            Note
          </label>
          <textarea
            id={inputId}
            value={draft}
            maxLength={NOTE_MAX_CHARS}
            rows={2}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm outline-none focus:border-teal-700"
          />
          <div className="flex gap-1">
            <Button type="submit" size="xs" disabled={busy || !trimmed || trimmed === text}>
              Save
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(text);
                setError(null);
                setMode("view");
              }}
            >
              Cancel
            </Button>
          </div>
          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
        </form>
      </li>
    );
  }

  return (
    <li className="group">
      <div className="flex items-start justify-between gap-2">
        <span>{text}</span>
        {onSave && onDelete && mode === "view" ? (
          <span className="flex shrink-0 gap-0.5 opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Edit note: ${text}`}
              title="Edit"
              onClick={() => {
                setDraft(text);
                setMode("edit");
              }}
            >
              <Pencil />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Delete note: ${text}`}
              title="Delete"
              onClick={() => setMode("confirm")}
            >
              <Trash2 />
            </Button>
          </span>
        ) : null}
      </div>
      {mode === "confirm" && onDelete ? (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-600">
          <span>Delete this note for every agent?</span>
          <Button type="button" size="xs" variant="destructive" disabled={busy} onClick={() => void run(onDelete)}>
            Delete
          </Button>
          <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setMode("view")}>
            Keep
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
    </li>
  );
};

/** "Delete all" for one Client, with a second press to confirm. */
const DeleteClientNotes = ({ client, onDelete }: { client: string; onDelete: () => Promise<string | null> }) => {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmDelete = async () => {
    setBusy(true);
    setError(null);
    const failure = await onDelete();
    setBusy(false);
    if (failure) setError(failure);
    else setConfirming(false);
  };
  if (!confirming) {
    return (
      <Button type="button" size="xs" variant="ghost" onClick={() => setConfirming(true)} className="text-slate-500">
        Delete all
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs text-slate-600">
      <span>Delete every note about {client}?</span>
      <Button
        type="button"
        size="xs"
        variant="destructive"
        disabled={busy}
        onClick={() => void confirmDelete()}
      >
        Delete all
      </Button>
      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
        Keep
      </Button>
      {error ? <span role="alert" className="text-red-700">{error}</span> : null}
    </span>
  );
};

const ClientNotesList = ({
  workingMemory,
  onChange,
}: {
  workingMemory: string | null;
  onChange?: SaveClientNoteChange;
}) => {
  const notes = workingMemory ? parseClientNotes(workingMemory) : [];
  if (notes === null) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm whitespace-pre-wrap text-slate-800">{workingMemory}</p>
      </div>
    );
  }
  if (notes.length === 0) {
    return (
      <p className="text-sm text-slate-600">
        No Client notes yet. Tell any agent a lasting fact about a Client, like a
        preference or a decision, and every agent will have it.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {notes.map(({ client, sections }) => (
        <li key={client} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <p className="text-sm font-semibold text-slate-900">{client}</p>
            {onChange ? (
              <DeleteClientNotes client={client} onDelete={() => onChange({ action: "deleteClient", client })} />
            ) : null}
          </div>
          {sections.map(({ field, label, items }) => (
            <div key={field} className="mt-2">
              <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-slate-800">
                {items.map(({ text, index }) => (
                  <NoteItem
                    key={`${field}-${index}-${text}`}
                    text={text}
                    onSave={
                      onChange
                        ? (next) => onChange({ action: "edit", client, field, index, expected: text, text: next })
                        : undefined
                    }
                    onDelete={
                      onChange
                        ? () => onChange({ action: "delete", client, field, index, expected: text })
                        : undefined
                    }
                  />
                ))}
              </ul>
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
};

const formatUpdated = (at: number) =>
  new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export const MemoryBody = ({
  state,
  agentLabel,
  onChange,
}: {
  state: MemoryViewState;
  agentLabel: string;
  /** Lets the operator edit and delete Client notes; without it the notes are read-only. */
  onChange?: SaveClientNoteChange;
}) => {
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
              Client notes, shared by every agent
            </h3>
            <ClientNotesList workingMemory={state.workingMemory} onChange={onChange} />
          </section>
          <p className="text-xs text-slate-500">
            {onChange
              ? "You can correct or delete any Client note here, and every agent sees the change. The notes from your conversations can't be edited yet."
              : "This is a read-only view."}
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

  const saveChange: SaveClientNoteChange = async (change) => {
    try {
      const response = await fetch(url, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      const body: unknown = await response.json().catch(() => null);
      const error =
        body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
          ? (body as { error: string }).error
          : null;
      if (response.ok) {
        const next = body && typeof body === "object" ? textOrNull((body as { workingMemory?: unknown }).workingMemory) : null;
        setState((current) => (current.kind === "ready" ? { ...current, workingMemory: next } : current));
        return null;
      }
      if (response.status === 409) {
        // Someone (or an agent) changed the notes meanwhile: show the latest ones.
        setReloadCount((count) => count + 1);
      }
      return error ?? "That change didn't save. Try again in a moment.";
    } catch {
      return "That change didn't save. Check your connection and try again.";
    }
  };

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
            <MemoryBody state={state} agentLabel={agentLabel} onChange={saveChange} />
          </div>
        </div>
      </dialog>
    </>
  );
};
