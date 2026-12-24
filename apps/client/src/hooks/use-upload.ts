import { useState } from "react";

import type { PickedFile } from "@/utils/file-type";

export type UploadStatus = "queued" | "uploading" | "ingesting" | "done" | "failed";

export type UploadItem = {
  file: PickedFile;
  status: UploadStatus;
};

/** Upload queue. Signed upload links from the agent server land in the Library phase. */
export const useUpload = () => {
  const [items, setItems] = useState<UploadItem[]>([]);

  const enqueue = (files: PickedFile[]) =>
    setItems((current) => [...current, ...files.map((file) => ({ file, status: "queued" as const }))]);

  return { items, enqueue };
};
