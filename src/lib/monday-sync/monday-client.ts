import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";
import type { MondayItemStatus, MondayOutboundItem } from "./map-task";

/**
 * An item as Monday.com holds it. Description and assignee are only mirrored
 * when their columns are configured; without one, Monday holds no value, so
 * the item reads as an empty description or no assignee.
 */
export type MondayItem = Omit<MondayOutboundItem, "status"> & {
  id: string;
  /**
   * Null when the label is blank or is none of the three AgencyOS mirrors,
   * such as Monday's "Stuck". createItem and an updateItem given a status
   * never answer null: Monday.com not taking the label is an error.
   */
  status: MondayItemStatus | null;
};

/** An item as read for an inbound event. */
export type MondayItemSnapshot = MondayItem & {
  /** The status column's text as Monday.com holds it; null when empty. */
  statusLabel: string | null;
};

export type MondayClient = {
  /** Reads an item; changes nothing in Monday.com. */
  readItem: (id: string) => Promise<MondayItemSnapshot>;
  createItem: (input: MondayOutboundItem) => Promise<MondayItem>;
  /** Changes only the fields given; a status left out keeps the item's label, whatever it is. */
  updateItem: (
    id: string,
    input: Partial<MondayOutboundItem>,
  ) => Promise<MondayItem>;
};

export type MondayClientErrorDetails = IntegrationErrorDetails & {
  /** Monday's `extensions.code` of the first GraphQL error, for example `ColumnValueException`. */
  code?: string;
};

export class MondayClientError extends IntegrationError {
  readonly code?: string;

  constructor(message: string, details: MondayClientErrorDetails = {}) {
    super("monday", message, details);
    this.name = "MondayClientError";
    this.code = details.code;
  }
}
