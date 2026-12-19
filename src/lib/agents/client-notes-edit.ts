import type { MastraMemory } from "@mastra/core/memory";
import { z } from "zod";
import { clientWorkingMemorySchema, type ClientWorkingMemory } from "./agent-memory";
import type { ChatMemoryScope } from "./project-manager-chat-api";

/**
 * The operator's own corrections to the shared Client notes, from the "What I
 * know" panel: change one note, delete one note, or delete everything noted
 * about one Client. Agents never call this; they keep using Mastra's
 * updateWorkingMemory tool under CLIENT_MEMORY_INSTRUCTIONS.
 *
 * Each change names the note it replaces by position and by its text as the
 * panel showed it. If an agent changed the notes in between, the change is
 * refused rather than applied to the wrong note.
 */

export const CLIENT_NOTE_FIELDS = ["preferences", "decisions", "contacts", "constraints"] as const;
export type ClientNoteField = (typeof CLIENT_NOTE_FIELDS)[number];

/** The longest note the panel accepts, in characters. */
export const CLIENT_NOTE_MAX_CHARS = 500;

const client = z.string().trim().min(1).max(200);
const noteRef = {
  client,
  field: z.enum(CLIENT_NOTE_FIELDS),
  index: z.number().int().min(0).max(999),
  /** The note's text as the panel showed it. */
  expected: z.string().max(10_000),
};

export const clientNoteEditSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("edit"), ...noteRef, text: z.string().trim().min(1).max(CLIENT_NOTE_MAX_CHARS) }),
  z.object({ action: z.literal("delete"), ...noteRef }),
  z.object({ action: z.literal("deleteClient"), client }),
]);

export type ClientNoteEdit = z.infer<typeof clientNoteEditSchema>;

export type ClientNoteEditResult =
  | { ok: true; notes: ClientWorkingMemory }
  | { ok: false; reason: "changed" };

/**
 * The stored notes, or none when nothing (or nothing readable) is stored yet.
 * The stored object itself is returned, not the schema's parsed copy, so a key
 * the schema doesn't know is kept when the record is written back.
 */
export const parseStoredClientNotes = (stored: string | null): ClientWorkingMemory => {
  if (!stored?.trim()) return {};
  try {
    const raw: unknown = JSON.parse(stored);
    return clientWorkingMemorySchema.safeParse(raw).success ? (raw as ClientWorkingMemory) : {};
  } catch {
    return {};
  }
};

const findClient = (notes: ClientWorkingMemory, name: string): string | undefined =>
  Object.keys(notes.clients ?? {}).find((key) => key === name);

/** Applies one change to a copy of the notes; nothing is changed when the note isn't there as shown. */
export const applyClientNoteEdit = (
  notes: ClientWorkingMemory,
  edit: ClientNoteEdit,
): ClientNoteEditResult => {
  const key = findClient(notes, edit.client);
  if (key === undefined) return { ok: false, reason: "changed" };
  const clients = { ...notes.clients };

  if (edit.action === "deleteClient") {
    delete clients[key];
    return { ok: true, notes: { ...notes, clients } };
  }

  const entry = { ...clients[key] };
  const items = [...(entry[edit.field] ?? [])];
  if (items[edit.index] !== edit.expected) return { ok: false, reason: "changed" };

  if (edit.action === "edit") {
    items[edit.index] = edit.text;
  } else {
    items.splice(edit.index, 1);
  }
  if (items.length > 0) {
    entry[edit.field] = items;
  } else {
    delete entry[edit.field];
  }
  if (CLIENT_NOTE_FIELDS.some((field) => (entry[field]?.length ?? 0) > 0)) {
    clients[key] = entry;
  } else {
    delete clients[key];
  }
  return { ok: true, notes: { ...notes, clients } };
};

/**
 * Reads the operator's notes, applies the change and stores the whole record
 * again. Returns the stored text, as the panel shows it, or null when the note
 * changed since the panel was opened.
 */
export const saveClientNoteEdit = async (
  memory: MastraMemory,
  scope: ChatMemoryScope,
  edit: ClientNoteEdit,
): Promise<string | null> => {
  const current = await memory.getWorkingMemory({ threadId: scope.thread, resourceId: scope.resource });
  const result = applyClientNoteEdit(parseStoredClientNotes(current), edit);
  if (!result.ok) return null;
  const workingMemory = JSON.stringify(result.notes);
  await memory.updateWorkingMemory({
    threadId: scope.thread,
    resourceId: scope.resource,
    workingMemory,
  });
  return workingMemory;
};
