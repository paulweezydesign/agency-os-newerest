import * as Sharing from "expo-sharing";
import { File, FileMode, Paths } from "expo-file-system";
import { Share } from "react-native";

import type { DocumentDownload } from "@/lib/data";

/**
 * Android and iOS share the document through the share sheet. The agent server
 * serves originals at the file URL, so it is fetched to the cache and shared as
 * a real file; without one, the extracted text is written out instead — as .txt,
 * since text is not a replacement for the bytes of a binary original. Web
 * downloads in download-document.web.ts.
 */
export const downloadDocument = async ({ content, fileName, mimeType, fileUri }: DocumentDownload) => {
  let name = fileName;
  let type = mimeType;

  // Extracted text is not a replacement for the bytes of a binary original.
  if (!fileUri?.startsWith("file://") && !type.startsWith("text/")) {
    name = `${name}.txt`;
    type = "text/plain";
  }

  const shareable = fileUri?.startsWith("file://")
    ? fileUri
    : await writeToCache(name, content, fileUri?.startsWith("http") ? fileUri : undefined);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(shareable, { mimeType: type, dialogTitle: name });
    return;
  }
  await Share.share({ title: name, message: content });
};

/** Writes the document to the cache as a file, downloading the original when there is one. */
const writeToCache = async (fileName: string, content: string, downloadUrl?: string): Promise<string> => {
  const file = new File(Paths.cache, fileName.replace(/[\\/]/g, "_"));
  if (downloadUrl) {
    const response = await fetch(downloadUrl);
    if (!response.ok) throw new Error("The file could not be downloaded");
    const handle = file.open(FileMode.WriteOnly);
    await handle.writeBytes(new Uint8Array(await response.arrayBuffer()));
    handle.close();
  } else {
    await file.write(content);
  }
  return file.uri;
};
