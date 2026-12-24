/** A file chosen on either platform, ready to upload. */
export type PickedFile = {
  uri: string;
  name: string;
  mimeType?: string;
  size?: number;
  /** The browser File, on web only */
  file?: File;
};

/** The types the ingestion pipeline extracts text from. */
export type FileType = "pdf" | "docx" | "markdown" | "html" | "text" | "image" | "unknown";

const EXTENSIONS: Record<string, FileType> = {
  pdf: "pdf",
  docx: "docx",
  md: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  txt: "text",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
};

export const fileTypeOf = (name: string): FileType => {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return name.includes(".") ? (EXTENSIONS[extension] ?? "unknown") : "unknown";
};
