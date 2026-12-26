import type { DocumentDownload } from "@/lib/data";

/** Web uses a browser download and revokes generated object URLs immediately afterwards. */
export const downloadDocument = ({ content, fileName, mimeType, fileUri }: DocumentDownload) => {
  const generatedUrl = fileUri ? null : URL.createObjectURL(new Blob([content], { type: mimeType }));
  const url = fileUri ?? generatedUrl!;
  const anchor = window.document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  window.document.body.append(anchor);
  anchor.click();
  anchor.remove();
  if (generatedUrl) setTimeout(() => URL.revokeObjectURL(generatedUrl), 0);
};
