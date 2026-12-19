import type { MastraMemory } from "@mastra/core/memory";
import { agentChatMemory } from "@/lib/agents/agent-memory";
import { parseStoredClientNotes, CLIENT_NOTE_FIELDS } from "@/lib/agents/client-notes-edit";

/**
 * Area 2, slice 6: the job kickoff's brief and SOW start from what the
 * operator has already told the agents about the Project's Client.
 *
 * Only two things decide which notes go in: the operator who started the Job
 * (each operator has their own notes) and the name of the Project's Client.
 * The name must match a Client in the notes exactly, ignoring case, spacing
 * and punctuation. There is no fuzzy match, because a near match could put one
 * Client's notes into another Client's brief.
 */

/** Reads the starting operator's notes about one Client, ready for a prompt, or null when there are none. */
export type ClientNotesReader = (input: {
  tenantId: string;
  userId: string;
  clientName: string;
}) => Promise<string | null>;

/** The most of the notes that go into one prompt, in characters. */
export const JOB_CLIENT_NOTES_MAX_CHARS = 4000;

const LABELS: Record<(typeof CLIENT_NOTE_FIELDS)[number], string> = {
  preferences: "Preferences",
  decisions: "Decisions",
  contacts: "Contacts",
  constraints: "Constraints",
};

/** Case, spacing and punctuation don't count; letters and digits in any script do. */
export const clientNameKey = (name: string): string =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** One Client's notes from the stored record, as plain text, or null when that Client has none. */
export const clientNotesFor = (stored: string | null, clientName: string): string | null => {
  const wanted = clientNameKey(clientName);
  if (!wanted) return null;
  const clients = parseStoredClientNotes(stored).clients ?? {};
  const key = Object.keys(clients).find((name) => clientNameKey(name) === wanted);
  if (key === undefined) return null;

  const record = clients[key] ?? {};
  const sections = CLIENT_NOTE_FIELDS.flatMap((field) => {
    const items = (record[field] ?? []).map((item) => item.trim()).filter(Boolean);
    return items.length > 0 ? [`${LABELS[field]}:\n${items.map((item) => `- ${item}`).join("\n")}`] : [];
  });
  if (sections.length === 0) return null;
  return sections.join("\n\n").slice(0, JOB_CLIENT_NOTES_MAX_CHARS);
};

/** Reads the notes from the agents' memory, under the operator's own resource. */
export const createMemoryClientNotesReader =
  (loadMemory: () => Promise<MastraMemory | null>): ClientNotesReader =>
  async ({ tenantId, userId, clientName }) => {
    const memory = await loadMemory();
    if (!memory) return null;
    // Client notes are resource-scoped: every agent thread of this operator shares
    // one record, so the thread named here only satisfies the call's shape.
    const scope = agentChatMemory({ tenantId, userId, agentName: "project-manager" });
    const stored = await memory.getWorkingMemory({ threadId: scope.thread, resourceId: scope.resource });
    return clientNotesFor(stored, clientName);
  };
