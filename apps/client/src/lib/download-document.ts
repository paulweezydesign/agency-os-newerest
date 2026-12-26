import { Share } from "react-native";

import type { DocumentDownload } from "@/lib/data";

/** Android shares the original file when one is available, otherwise its extracted text. */
export const downloadDocument = async ({ content, fileName, fileUri }: DocumentDownload) => {
  await Share.share({ title: fileName, message: content, ...(fileUri ? { url: fileUri } : {}) });
};
