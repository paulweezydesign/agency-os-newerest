import { randomUUID } from "node:crypto";
import { RequestContext } from "@mastra/core/request-context";
import { z } from "zod";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  chatBodySchema,
  chatFailed,
  generateReply,
  toChatTurn,
  streamReply,
  type ChatAgent,
} from "./project-manager-chat-api";
import type { SeedTeammateRole } from "./seed-roster";

type ErrorBody = { error: string };

export type TeammateChatSuccessBody = {
  message: string;
  agentName: string;
  correlationId: string;
};

export type TeammateChatApiResult =
  | { status: 200; body: TeammateChatSuccessBody; stream?: undefined }
  | {
      status: 200;
      body: TeammateChatSuccessBody;
      stream: ReadableStream<Uint8Array>;
    }
  | { status: 400 | 401 | 403 | 502; body: ErrorBody; stream?: undefined };

export type TeammateChatAgent = ChatAgent;

const requireOperator = (session: AuthSession) => {
  const access = resolveOperatorApiAccess(session);
  switch (access.status) {
    case "unauthenticated":
      return {
        ok: false as const,
        result: {
          status: 401 as const,
          body: { error: "Unauthorized" },
        },
      };
    case "forbidden":
      return {
        ok: false as const,
        result: {
          status: 403 as const,
          body: { error: "Forbidden" },
        },
      };
    case "allow":
      return { ok: true as const, context: access.context };
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }
};

export const handleTeammateChat = async ({
  session,
  body,
  headers,
  agent,
  agentName,
}: {
  session: AuthSession;
  body: unknown;
  headers?: Headers;
  agent: TeammateChatAgent;
  agentName: SeedTeammateRole | string;
}): Promise<TeammateChatApiResult> => {
  const access = requireOperator(session);
  if (!access.ok) {
    return access.result;
  }

  const parsed = chatBodySchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: "Invalid request" } };
  }

  const correlationId =
    headers?.get("x-correlation-id")?.trim() || randomUUID();
  const requestContext = new RequestContext();
  requestContext.set("tenantId", access.context.tenantId);
  requestContext.set("correlationId", correlationId);

  const { input, memory } = toChatTurn(agent, parsed.data, {
    tenantId: access.context.tenantId,
    userId: access.context.userId,
    agentName,
  });

  if (parsed.data.stream) {
    const replyStream = await streamReply(
      agent,
      input,
      requestContext,
      agentName,
      memory,
    );
    if (!replyStream) {
      return chatFailed();
    }
    return {
      status: 200,
      body: {
        message: "",
        agentName,
        correlationId,
      },
      stream: replyStream,
    };
  }

  const reply = await generateReply(
    agent,
    input,
    requestContext,
    agentName,
    memory,
  );
  if (reply === null) {
    return chatFailed();
  }

  return {
    status: 200,
    body: {
      message: reply,
      agentName,
      correlationId,
    },
  };
};
