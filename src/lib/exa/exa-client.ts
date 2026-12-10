import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type ExaSearchResult = {
  title: string;
  url: string;
  snippet: string;
};

export type ExaClient = {
  search: (input: {
    query: string;
    numResults?: number;
  }) => Promise<ExaSearchResult[]>;
};

export class ExaClientError extends IntegrationError {
  constructor(message: string, details: IntegrationErrorDetails = {}) {
    super("exa", message, details);
    this.name = "ExaClientError";
  }
}
