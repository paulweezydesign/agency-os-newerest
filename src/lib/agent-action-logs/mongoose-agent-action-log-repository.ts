import {
  InvalidAgentActionLogCursorError,
  toAgentActionLogPage,
  type AgentActionLogPageQuery,
  type AgentActionLogRepository,
} from "./agent-action-log-repository";
import type { AgentActionLogCreateInput } from "./schemas";
import { getAgentActionLogModel } from "./agent-action-log-model";
import type { AgentActionLog } from "./schemas";

const toLog = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  agentName: string;
  toolName: string;
  input: unknown;
  output: unknown;
  status: "success" | "error";
  correlationId: string;
  projectId?: string | null;
  taskId?: string | null;
  clientId?: string | null;
  timestamp: Date;
}): AgentActionLog => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  agentName: doc.agentName,
  toolName: doc.toolName,
  input: doc.input,
  output: doc.output,
  status: doc.status,
  correlationId: doc.correlationId,
  projectId: doc.projectId ?? undefined,
  taskId: doc.taskId ?? undefined,
  clientId: doc.clientId ?? undefined,
  timestamp: doc.timestamp.toISOString(),
});

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * One page of a tenant's entries, newest first, read through the index
 * { tenantId, timestamp, _id } or, with a correlation id, { tenantId,
 * correlationId, timestamp, _id }. Ties within a millisecond go by _id, so a
 * cursor never skips or repeats an entry. Reads one entry past the page to
 * tell whether an older page exists.
 */
export const agentActionLogPageQuery = ({
  tenantId,
  limit,
  correlationId,
  before,
}: AgentActionLogPageQuery) => {
  if (before && !OBJECT_ID.test(before.id)) {
    throw new InvalidAgentActionLogCursorError();
  }
  const at = before ? new Date(before.timestamp) : undefined;
  if (at && Number.isNaN(at.getTime())) {
    throw new InvalidAgentActionLogCursorError();
  }

  const scope = { tenantId, ...(correlationId === undefined ? {} : { correlationId }) };
  return {
    // Each branch repeats the scope, so each reads its own index range and the
    // two merge in sort order: no entry is fetched only to be thrown away.
    filter: at && before
      ? {
          $or: [
            { ...scope, timestamp: { $lt: at } },
            // Mongoose casts the id to an ObjectId, as the schema's _id.
            { ...scope, timestamp: at, _id: { $lt: before.id } },
          ],
        }
      : scope,
    sort: { timestamp: -1, _id: -1 } as const,
    limit: limit + 1,
  };
};

export const createMongooseAgentActionLogRepository =
  (): AgentActionLogRepository => ({
    append: async (input: AgentActionLogCreateInput) => {
      const model = getAgentActionLogModel();
      const doc = new model({
        tenantId: input.tenantId,
        agentName: input.agentName,
        toolName: input.toolName,
        input: input.input,
        output: input.output,
        status: input.status,
        correlationId: input.correlationId,
        projectId: input.projectId,
        taskId: input.taskId,
        clientId: input.clientId,
      });
      await doc.save();
      return toLog(doc);
    },
    listByCorrelationId: async (tenantId, correlationId) => {
      const model = getAgentActionLogModel();
      const docs = await model
        .find({ tenantId, correlationId })
        .sort({ timestamp: -1 })
        .exec();
      return docs.map(toLog);
    },
    listPage: async (query) => {
      const { filter, sort, limit } = agentActionLogPageQuery(query);
      const docs = await getAgentActionLogModel()
        .find(filter)
        .sort(sort)
        .limit(limit)
        .exec();
      return toAgentActionLogPage(docs.map(toLog), query.limit);
    },
  });
