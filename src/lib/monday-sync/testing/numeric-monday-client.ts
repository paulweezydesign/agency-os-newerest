import type { MondayItemStatus } from "../map-task";
import { MondayClientError, type MondayClient, type MondayItem } from "../monday-client";

// A new board's labels, which the adapter uses when none are configured.
const STATUS_LABELS: Record<MondayItemStatus, string> = {
  not_started: "Not started",
  working_on_it: "Working on it",
  done: "Done",
};

// The label an item with a null status holds: one AgencyOS does not map.
const UNMAPPED_LABEL = "Stuck";

/**
 * Test-only. Keeps items in memory under numeric ids like Monday.com's, which
 * the mirror needs to treat a Task as linked, and records every call. An
 * update of a missing item fails the way the adapter reports a deleted item.
 * An item whose status is set to null holds "Stuck"; like the adapter, an
 * update that sends no status keeps it and answers null.
 */
export const createNumericMondayClient = (firstId = 2_000_000_001) => {
  const items = new Map<string, MondayItem>();
  const calls: Array<{ method: "readItem" | "createItem" | "updateItem"; id?: string }> = [];
  let nextId = firstId;

  const missing = () =>
    new MondayClientError(
      "Monday.com refused change_multiple_column_values: Item not found.",
      { status: 200, code: "ResourceNotFoundException", outcome: "not_performed" },
    );

  const client: MondayClient = {
    readItem: async (id) => {
      calls.push({ method: "readItem", id });
      const item = items.get(id);
      if (!item) throw missing();
      return { ...item, statusLabel: item.status === null ? UNMAPPED_LABEL : STATUS_LABELS[item.status] };
    },
    createItem: async (input) => {
      calls.push({ method: "createItem" });
      const item: MondayItem = { id: String(nextId), ...input };
      nextId += 1;
      items.set(item.id, item);
      return item;
    },
    updateItem: async (id, input) => {
      calls.push({ method: "updateItem", id });
      const current = items.get(id);
      if (!current) throw missing();
      const updated: MondayItem = { ...current, ...input, id };
      items.set(id, updated);
      return updated;
    },
  };

  return { client, items, calls };
};
