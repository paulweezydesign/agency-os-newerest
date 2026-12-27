import type { DocumentDownload } from "@/lib/data";

/**
 * Web downloads through the browser. The agent server serves the original at
 * the file URL, so it is fetched under its own name instead of navigating to it;
 * without one, the extracted text is downloaded as .txt, since text is not a
 * replacement for the bytes of a binary original.
 */
export const downloadDocument = async ({ content, fileName, mimeType, fileUri }: DocumentDownload) => {
  let name = fileName;
  let type = mimeType;
  if (!fileUri && !type.startsWith("text/")) {
    name = `${name}.txt`;
    type = "text/plain";
  }
  const bytes = fileUri ? await (await fetch(fileUri)).arrayBuffer() : content;
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const anchor = window.document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = "none";
  window.document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};
