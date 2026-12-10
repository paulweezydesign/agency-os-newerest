import { MondayClientError, type MondayClient, type MondayItem } from "../monday-client";

/**
 * Test-only. Keeps items in memory under numeric ids like Monday.com's, which
 * the mirror needs to treat a Task as linked, and records every call. An
 * update of a missing item fails the way the adapter reports a deleted item.
 */
export const createNumericMondayClient = (firstId = 2_000_000_001) => {
  const items = new Map<string, MondayItem>();
  const calls: Array<{ method: "createItem" | "updateItem"; id?: string }> = [];
  let nextId = firstId;

  const client: MondayClient = {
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
      if (!current) {
        throw new MondayClientError(
          "Monday.com refused change_multiple_column_values: Item not found.",
          { status: 200, code: "ResourceNotFoundException", outcome: "not_performed" },
        );
      }
      const updated: MondayItem = { ...current, ...input, id };
      items.set(id, updated);
      return updated;
    },
  };

  return { client, items, calls };
};
