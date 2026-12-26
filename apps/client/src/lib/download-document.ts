import * as Sharing from "expo-sharing";
import { File, Paths } from "expo-file-system";
import { Platform, Share } from "react-native";

import type { DocumentDownload } from "@/lib/data";

/**
 * Web downloads the file; Android and iOS share it through the share sheet.
 * React Native's Share.share discards the file URL on Android, so the document
 * is written to the cache and shared as a file with expo-sharing instead.
 */
export const downloadDocument = async ({ content, fileName, mimeType, fileUri }: DocumentDownload) => {
  if (Platform.OS === "web") {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    return;
  }

  // Extracted text is not a replacement for the bytes of a binary original.
  if (!fileUri?.startsWith("file://") && !mimeType.startsWith("text/")) {
    fileName = `${fileName}.txt`;
    mimeType = "text/plain";
  }

  // An original that is already a local file is shared as-is.
  const shareable = fileUri?.startsWith("file://") ? fileUri : await writeCacheFile(fileName, content);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(shareable, { mimeType, dialogTitle: fileName });
    return;
  }
  await Share.share({ title: fileName, message: content });
};

/** The extracted text is written out as the document's file when no original is at hand. */
const writeCacheFile = async (fileName: string, content: string): Promise<string> => {
  const file = new File(Paths.cache, fileName.replace(/[\\/]/g, "_"));
  await file.write(content);
  return file.uri;
};
