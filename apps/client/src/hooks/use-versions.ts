import { useState } from "react";

export type Version = {
  id: string;
  number: number;
  effectiveDate: string;
  author: string;
  changeNote?: string;
};

/** Version history for one versioned item. Loading lands in the Curation phase. */
export const useVersions = (itemId: string) => {
  const [versions, setVersions] = useState<Version[]>([]);

  return { itemId, versions, setVersions };
};
