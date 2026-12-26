import { useCallback, useState } from "react";

import { uploadDocuments } from "@/lib/data";
import { fileTypeOf, type PickedFile } from "@/utils/file-type";

export type UploadStatus = "queued" | "uploading" | "ingesting" | "done" | "failed";

export type UploadItem = {
  id: string;
  file: PickedFile;
  status: UploadStatus;
};

/** Upload queue. Signed upload links from the agent server replace the data call later. */
export const useUpload = (onComplete?: () => void) => {
  const [items, setItems] = useState<UploadItem[]>([]);

  const update = useCallback((id: string, status: UploadStatus) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, status } : item)));
  }, []);

  const start = useCallback(
    async (entries: UploadItem[]) => {
      const supported = entries.filter((entry) => fileTypeOf(entry.file.name) !== "unknown");
      entries
        .filter((entry) => fileTypeOf(entry.file.name) === "unknown")
        .forEach((entry) => update(entry.id, "failed"));
      if (!supported.length) return;
      supported.forEach((entry) => update(entry.id, "uploading"));
      try {
        await uploadDocuments(supported.map((entry) => ({ name: entry.file.name, type: fileTypeOf(entry.file.name), uri: entry.file.uri, mimeType: entry.file.mimeType })));
        supported.forEach((entry) => update(entry.id, "ingesting"));
        onComplete?.();
        supported.forEach((entry) => update(entry.id, "done"));
      } catch {
        supported.forEach((entry) => update(entry.id, "failed"));
      }
    },
    [update, onComplete],
  );

  const enqueue = useCallback(
    (files: PickedFile[]) => {
      const entries = files.map((file, index) => ({
        id: `${Date.now()}-${index}`,
        file,
        status: "queued" as const,
      }));
      setItems((current) => [...current, ...entries]);
      void start(entries);
    },
    [start],
  );

  const retry = useCallback(
    (id: string) => {
      const entry = items.find((item) => item.id === id);
      if (entry) void start([entry]);
    },
    [items, start],
  );

  return { items, enqueue, retry };
};
