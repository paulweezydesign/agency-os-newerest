import { ZodError } from "zod";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  IntegrationError,
  IntegrationNotConfiguredError,
} from "@/lib/integrations/errors";
import type { KnowledgeBase, KnowledgeDocument } from "./knowledge-base";
import {
  RESEARCH_SOURCE_PREFIX,
  ingestDocumentInputSchema,
  queryKnowledgeInputSchema,
  type KnowledgeQueryResult,
} from "./schemas";

type ErrorBody = { error: string };

export type ApiResult<T> =
  | { status: 200 | 201; body: T }
  | { status: 400 | 401 | 403 | 502 | 503; body: ErrorBody };

// Integration messages name the service and never carry a credential.
const toFailure = (error: unknown): ApiResult<never> => {
  if (error instanceof ZodError) {
    return { status: 400, body: { error: "Invalid request" } };
  }
  if (error instanceof IntegrationNotConfiguredError) {
    return { status: 503, body: { error: error.message } };
  }
  if (error instanceof IntegrationError) {
    return { status: 502, body: { error: error.message } };
  }
  throw error;
};

const toAuthError = (
  status: "unauthenticated" | "forbidden",
): ApiResult<never> => {
  switch (status) {
    case "unauthenticated":
      return { status: 401, body: { error: "Unauthorized" } };
    case "forbidden":
      return { status: 403, body: { error: "Forbidden" } };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

export const handleIngestDocument = async (input: {
  session: AuthSession;
  knowledgeBase: KnowledgeBase;
  body: unknown;
}): Promise<
  ApiResult<Pick<KnowledgeDocument, "id" | "sourceId" | "title">>
> => {
  const access = resolveOperatorApiAccess(input.session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return toAuthError(access.status);
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  try {
    const parsed = ingestDocumentInputSchema.parse(input.body);
    if (parsed.sourceId.startsWith(RESEARCH_SOURCE_PREFIX)) {
      return {
        status: 400,
        body: {
          error: `Source ids starting with "${RESEARCH_SOURCE_PREFIX}" belong to the Research agent. Choose another sourceId.`,
        },
      };
    }
    const doc = await input.knowledgeBase.ingest(
      access.context.tenantId,
      parsed,
    );
    return {
      status: 201,
      body: { id: doc.id, sourceId: doc.sourceId, title: doc.title },
    };
  } catch (error) {
    return toFailure(error);
  }
};

export const handleQueryKnowledge = async (input: {
  session: AuthSession;
  knowledgeBase: KnowledgeBase;
  body: unknown;
}): Promise<ApiResult<KnowledgeQueryResult>> => {
  const access = resolveOperatorApiAccess(input.session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return toAuthError(access.status);
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  try {
    const parsed = queryKnowledgeInputSchema.parse(input.body);
    const result = await input.knowledgeBase.query(
      access.context.tenantId,
      parsed,
    );
    return { status: 200, body: result };
  } catch (error) {
    return toFailure(error);
  }
};
