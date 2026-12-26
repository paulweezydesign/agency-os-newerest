import { useCallback } from "react";

import { listVersions, rollback, type VersionedKind } from "@/lib/data";
import { useScreenData } from "@/hooks/use-screen-data";
import type { VersionedItem } from "@/types";

export type { DocVersion as Version } from "@/types";

/** Version history for one versioned item. */
export const useVersions = (kind: VersionedKind, itemId: string) => {
  const { data, loading, error, reload } = useScreenData<VersionedItem | null>(
    () => listVersions(kind, itemId),
    [kind, itemId],
  );

  const rollbackTo = useCallback(
    async (versionId: string) => {
      await rollback(kind, itemId, versionId);
      reload();
    },
    [kind, itemId, reload],
  );

  return { itemId, item: data, versions: data?.versions ?? [], loading, error, reload, rollbackTo };
};
