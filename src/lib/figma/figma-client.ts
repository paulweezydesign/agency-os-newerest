import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type FigmaFile = {
  key: string;
  name: string;
};

export type FigmaClient = {
  getFile: (input: { fileKey: string }) => Promise<FigmaFile>;
};

export class FigmaClientError extends IntegrationError {
  constructor(message: string, details: IntegrationErrorDetails = {}) {
    super("figma", message, details);
    this.name = "FigmaClientError";
  }
}

const FIGMA_FILE_KEY =
  /^https:\/\/(?:www\.)?figma\.com\/(?:file|design)\/([A-Za-z0-9]+)/;

export const parseFigmaFileKey = (figmaUrl: string): string => {
  const match = FIGMA_FILE_KEY.exec(figmaUrl.trim());
  if (!match) {
    throw new FigmaClientError(
      `Invalid Figma URL "${figmaUrl}". Expected https://www.figma.com/file/<key>/... or /design/<key>/...`,
    );
  }
  return match[1]!;
};
