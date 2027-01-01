import type { DocVersion } from "@/types";

/** The "as of" view: the newest version effective on or before the given day. */
export const versionAsOf = (versions: DocVersion[], day: string): DocVersion | null =>
  versions.find((version) => version.effectiveDate <= day) ?? null;
