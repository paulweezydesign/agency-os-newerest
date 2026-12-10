import {
  FigmaClientError,
  type FigmaClient,
  type FigmaFile,
} from "./figma-client";

/** Test-only. Runtime code must never import this file. */
export type InMemoryFigmaClient = FigmaClient & {
  files: Map<string, FigmaFile>;
  seedFile: (file: FigmaFile) => void;
  failNext: (error?: string) => void;
  clear: () => void;
};

export const createInMemoryFigmaClient = (): InMemoryFigmaClient => {
  const files = new Map<string, FigmaFile>();
  let nextError: string | null = null;

  return {
    files,
    seedFile: (file) => {
      files.set(file.key, file);
    },
    failNext: (error = "Figma unavailable") => {
      nextError = error;
    },
    clear: () => {
      files.clear();
      nextError = null;
    },
    getFile: async ({ fileKey }) => {
      if (nextError) {
        const error = nextError;
        nextError = null;
        throw new FigmaClientError(error);
      }

      const file = files.get(fileKey);
      if (!file) {
        throw new FigmaClientError(
          `Figma file "${fileKey}" was not found. Check the link and token access.`,
        );
      }
      return file;
    },
  };
};
