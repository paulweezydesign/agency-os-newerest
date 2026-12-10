import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";
import type { MondayOutboundItem } from "./map-task";

/**
 * An item as Monday.com holds it. Description and assignee are only mirrored
 * when their columns are configured; without one, Monday holds no value, so
 * the item reads as an empty description or no assignee.
 */
export type MondayItem = MondayOutboundItem & {
  id: string;
};

export type MondayClient = {
  createItem: (input: MondayOutboundItem) => Promise<MondayItem>;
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
