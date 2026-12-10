import { randomUUID } from "node:crypto";
import type { SlackNotifier } from "@/lib/slack/notify";
import type { SyncLogRepository } from "./sync-log-repository";

/** Posts every Linear sync log entry that is not a success to Slack. */
export const createNotifyingLinearSyncLogRepository = (
  inner: SyncLogRepository,
  notifier: Pick<SlackNotifier, "notifySyncFailure">,
): SyncLogRepository => ({
  append: async (input) => {
    const log = await inner.append(input);
    if (log.outcome !== "success") {
      await notifier.notifySyncFailure({
        tenantId: log.tenantId,
        tracker: "linear",
        log,
        correlationId: randomUUID(),
      });
    }
    return log;
  },
  listByTenant: (tenantId, limit) => inner.listByTenant(tenantId, limit),
});
