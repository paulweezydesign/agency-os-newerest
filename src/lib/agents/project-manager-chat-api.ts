import { randomUUID } from "node:crypto";
import { RequestContext } from "@mastra/core/request-context";
import { z } from "zod";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  notConfiguredError,
  readIntegration,
  type EnvSource,
} from "@/lib/integrations/registry";
import { isGatewayReachable, readLlmProvider } from "@/lib/llm/model";
import { PROJECT_MANAGER_AGENT_NAME } from "@/mastra/tools/task-tools";
import { AGENT_MEMORY_FALLBACK, agentChatMemory } from "./agent-memory";

type ErrorBody = { error: string };

export type ChatSuccessBody = {
  message: string;
  agentName: typeof PROJECT_MANAGER_AGENT_NAME;
  correlationId: string;
};

export type ApiResult<T> =
  | { status: 200; body: T; stream?: undefined }
  | { status: 200; body: ChatSuccessBody; stream: ReadableStream<Uint8Array> }
  | { status: 400 | 401 | 403 | 502; body: ErrorBody; stream?: undefined };

/** What agent.stream() resolves to. Mastra ends textStream normally when the model call fails and keeps the failure on `error`. */
export type ChatStreamOutput = {
  textStream: AsyncIterable<string>;
  error?: Error;
  /** Set when a processor stopped the turn before the model ran, such as observational memory whose Observer call failed. */
  tripwire?: ChatTripwire;
};

/** Only processorId is read: Mastra's reason can quote a provider's error message. */
export type ChatTripwire = { processorId?: string };

export type ChatTurn =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string };

/** One new message, or the earlier turns of this chat followed by it. */
export type ChatInput = string | ChatTurn[];

/** Which stored conversation a turn belongs to, for an agent with memory. */
export type ChatMemoryScope = { resource: string; thread: string };

export type ChatCallOptions = {
  requestContext: RequestContext;
  memory?: ChatMemoryScope;
  /** Aborted when chat gives up on the reply; Mastra then stops the model call and runs no more tools. */
  abortSignal?: AbortSignal;
};

export type ChatAgent = {
  generate: (
    message: ChatInput,
    options: ChatCallOptions,
  ) => Promise<{ text: string; tripwire?: ChatTripwire }>;
  stream: (
    message: ChatInput,
    options: ChatCallOptions,
  ) => Promise<ChatStreamOutput>;
  /** Mastra agents have it; true when the agent keeps its own observational memory. */
  hasOwnMemory?: () => boolean;
};

/** The most earlier turns a chat request may carry, and the longest each may be. */
export const CHAT_HISTORY_MAX_TURNS = 20;
export const CHAT_HISTORY_MAX_CHARS = 8000;

const chatTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(CHAT_HISTORY_MAX_CHARS),
});

/**
 * The browser keeps the chat and sends its earlier turns with each message, so
 * the agent can follow up on what it said ("create the tasks from that brief").
 * They come from the signed-in operator's own browser, like the message itself.
 */
export const chatBodySchema = z.object({
  message: z.string().trim().min(1, "message is required"),
  stream: z.boolean().optional(),
  history: z.array(chatTurnSchema).max(CHAT_HISTORY_MAX_TURNS).optional(),
});

/** What the agent is sent: the message alone, or the earlier turns then the message. */
export const toChatInput = ({
  message,
  history,
}: {
  message: string;
  history?: { role: "user" | "assistant"; content: string }[];
}): ChatInput =>
  history && history.length > 0
    ? [
        ...history.map(({ role, content }): ChatTurn =>
          role === "user" ? { role, content } : { role, content },
        ),
        { role: "user", content: message },
      ]
    : message;

/**
 * What one chat turn sends the agent. An agent with memory loads the earlier
 * turns from its own store, so it gets only the new message (Mastra warns that
 * sending the history as well duplicates turns); the operator's thread with
 * that agent is named in `memory`. Without memory, the browser's history goes
 * along as before.
 */
export const toChatTurn = (
  agent: ChatAgent,
  data: {
    message: string;
    history?: { role: "user" | "assistant"; content: string }[];
  },
  scope: { tenantId: string; userId: string; agentName: string },
): { input: ChatInput; memory?: ChatMemoryScope } =>
  agent.hasOwnMemory?.()
    ? { input: data.message, memory: agentChatMemory(scope) }
    : { input: toChatInput(data) };

export type ProjectManagerChatAgent = ChatAgent;

export class AgentChatUnavailable extends Error {
  override name = "AgentChatUnavailable";
}

/** Every chat agent factory calls this first, so nothing is built or read while chat cannot run. */
export const requireAgentChatModel = (env: EnvSource = process.env): void => {
  if (readLlmProvider(env) === "gateway") {
    if (!isGatewayReachable(env)) {
      throw new AgentChatUnavailable(
        "Agent chat is set to run through AI Gateway (LLM_PROVIDER=gateway), but the gateway can't sign in here. Set AI_GATEWAY_API_KEY, or run on Vercel where the deployment's OIDC token is used.",
      );
    }
  } else if (!readIntegration("openai", env).configured) {
    throw notConfiguredError("openai", env);
  }
  // Mastra's model router and the AI SDK's OpenAI provider send every chat request, with the key, to OPENAI_BASE_URL when it is set.
  if (env.OPENAI_BASE_URL?.trim() || process.env.OPENAI_BASE_URL?.trim()) {
    throw new AgentChatUnavailable(
      "Custom OpenAI endpoints are not supported for agent chat: OPENAI_BASE_URL would send chat requests and the OpenAI key to another host. Remove it from the server environment.",
    );
  }
};

export const toAgentChatUnavailable = (
  error: unknown,
): { status: 503; body: ErrorBody } | null =>
  error instanceof IntegrationNotConfiguredError ||
  error instanceof AgentChatUnavailable
    ? { status: 503, body: { error: error.message } }
    : null;

export const AGENT_CHAT_FAILED_MESSAGE =
  "The AI model did not answer. Try again; if it keeps failing, check the server log.";

export const chatFailed = (): { status: 502; body: ErrorBody } => ({
  status: 502,
  body: { error: AGENT_CHAT_FAILED_MESSAGE },
});

// The class name only: a provider's error message can carry a host, a key fragment or the prompt.
const CLASS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/;

const reportChatFailure = (agentName: string, error: unknown): void => {
  const kind =
    error instanceof Error && CLASS_NAME.test(error.name)
      ? error.name
      : "unknown error";
  console.error(`[agents] ${agentName} chat failed: ${kind}`);
};

/** The tripwire observational memory sets when its Observer or Reflector call failed. */
const isMemoryFailure = (tripwire: ChatTripwire | undefined): boolean =>
  tripwire?.processorId === "observational-memory";

/**
 * When observational memory could not observe, Mastra stops the turn with an
 * empty reply, and keeps doing so on every turn until the Observer works
 * again. The turn is answered again from plain message history on the same
 * thread instead, so a broken Observer costs memory, not chat.
 */
const reportMemoryFailure = (agentName: string): void => {
  console.error(`[agents] ${agentName} memory observation failed; answered from recent messages`);
};

const callOptions = (
  requestContext: RequestContext,
  memory: ChatMemoryScope | undefined,
  abortSignal: AbortSignal,
): ChatCallOptions =>
  memory ? { requestContext, memory, abortSignal } : { requestContext, abortSignal };

/** How long the model may take to send a reply's first text, or all of it without streaming. */
export const FIRST_TEXT_LIMIT_MS = 60_000;

/** How long the model may take to send each later piece of a streamed reply. */
const NEXT_TEXT_LIMIT_MS = 30_000;

/** The model sent no text within its limit. */
class ChatTimedOut extends Error {
  override name = "ChatTimedOut";
}

/** Settles as `wait` does, or fails with ChatTimedOut once `deadline` (ms since the epoch) passes. */
const beforeDeadline = async <T>(wait: Promise<T>, deadline: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      wait,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ChatTimedOut()), deadline - Date.now());
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The reply text, or null when the model call failed or took too long (already logged). */
export const generateReply = async (
  agent: ChatAgent,
  message: ChatInput,
  requestContext: RequestContext,
  agentName: string,
  memory?: ChatMemoryScope,
): Promise<string | null> => {
  const call = new AbortController();
  const deadline = Date.now() + FIRST_TEXT_LIMIT_MS;
  const generate = () =>
    beforeDeadline(
      agent.generate(message, callOptions(requestContext, memory, call.signal)),
      deadline,
    );
  try {
    let generated = await generate();
    if (memory && isMemoryFailure(generated.tripwire)) {
      reportMemoryFailure(agentName);
      requestContext.set(AGENT_MEMORY_FALLBACK, true);
      generated = await generate();
    }
    if (generated.tripwire) {
      throw new ChatStopped();
    }
    return generated.text;
  } catch (error) {
    // A call that took too long is still running, and could still use its tools.
    call.abort();
    reportChatFailure(agentName, error);
    return null;
  }
};

/** A processor stopped the turn; its reason is not logged, since it can quote a provider error. */
class ChatStopped extends Error {
  override name = "ChatStopped";
}

/**
 * Waits for the first piece of text, so a model call that fails before any
 * text arrives becomes an error status instead of an empty 200. A failure
 * after that errors the stream, so the reader rejects. Text that does not come
 * within its limit counts as a failure, and the model call is stopped. Returns
 * null when the model call failed (already logged).
 */
export const streamReply = async (
  agent: ChatAgent,
  message: ChatInput,
  requestContext: RequestContext,
  agentName: string,
  memory?: ChatMemoryScope,
): Promise<ReadableStream<Uint8Array> | null> => {
  const call = new AbortController();
  let output!: ChatStreamOutput;
  let iterator!: AsyncIterator<string>;
  const start = async (deadline: number) => {
    output = await beforeDeadline(
      agent.stream(message, callOptions(requestContext, memory, call.signal)),
      deadline,
    );
    iterator = output.textStream[Symbol.asyncIterator]();
  };

  // return() waits for a pending read, which only the abort ends, so it is not awaited.
  // There is no iterator yet when agent.stream() itself took too long.
  const stop = () => {
    call.abort();
    iterator?.return?.().catch(() => undefined);
  };

  const nextText = async (deadline: number): Promise<string | null> => {
    for (;;) {
      const step = await beforeDeadline(iterator.next(), deadline);
      if (step.done) {
        if (output.error) {
          throw output.error;
        }
        if (output.tripwire) {
          throw new ChatStopped();
        }
        return null;
      }
      if (step.value) {
        return step.value;
      }
    }
  };

  const firstTextBy = Date.now() + FIRST_TEXT_LIMIT_MS;
  let pending: string | null;
  try {
    await start(firstTextBy);
    try {
      pending = await nextText(firstTextBy);
    } catch (error) {
      // A tripwire stops the turn before any text, so nothing was sent yet.
      if (!(memory && error instanceof ChatStopped && isMemoryFailure(output.tripwire))) {
        throw error;
      }
      reportMemoryFailure(agentName);
      requestContext.set(AGENT_MEMORY_FALLBACK, true);
      await start(firstTextBy);
      pending = await nextText(firstTextBy);
    }
  } catch (error) {
    stop();
    reportChatFailure(agentName, error);
    return null;
  }

  let ended = pending === null;
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      if (pending === null && !ended) {
        try {
          pending = await nextText(Date.now() + NEXT_TEXT_LIMIT_MS);
        } catch (error) {
          stop();
          reportChatFailure(agentName, error);
          controller.error(new Error(AGENT_CHAT_FAILED_MESSAGE));
          return;
        }
        ended = pending === null;
      }
      if (pending === null) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(pending));
      pending = null;
    },
    cancel: async () => {
      await iterator.return?.();
    },
  });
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

const requireOperator = (session: AuthSession) => {
  const access = resolveOperatorApiAccess(session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return { ok: false as const, result: toAuthError(access.status) };
    case "allow":
      return { ok: true as const, context: access.context };
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }
};

const readCorrelationId = (headers?: Headers): string => {
  const fromHeader = headers?.get("x-correlation-id")?.trim();
  return fromHeader && fromHeader.length > 0 ? fromHeader : randomUUID();
};

const buildRequestContext = (tenantId: string, correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", tenantId);
  requestContext.set("correlationId", correlationId);
  return requestContext;
};

export const handleProjectManagerChat = async ({
  session,
  body,
  headers,
  agent,
}: {
  session: AuthSession;
  body: unknown;
  headers?: Headers;
  agent: ProjectManagerChatAgent;
}): Promise<ApiResult<ChatSuccessBody>> => {
  const access = requireOperator(session);
  if (!access.ok) {
    return access.result;
  }

  const parsed = chatBodySchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: "Invalid request" } };
  }

  const correlationId = readCorrelationId(headers);
  const requestContext = buildRequestContext(
    access.context.tenantId,
    correlationId,
  );
  const { stream } = parsed.data;
  const { input: message, memory } = toChatTurn(agent, parsed.data, {
    tenantId: access.context.tenantId,
    userId: access.context.userId,
    agentName: PROJECT_MANAGER_AGENT_NAME,
  });

  if (stream) {
    const replyStream = await streamReply(
      agent,
      message,
      requestContext,
      PROJECT_MANAGER_AGENT_NAME,
      memory,
    );
    if (!replyStream) {
      return chatFailed();
    }
    return {
      status: 200,
      body: {
        message: "",
        agentName: PROJECT_MANAGER_AGENT_NAME,
        correlationId,
      },
      stream: replyStream,
    };
  }

  const reply = await generateReply(
    agent,
    message,
    requestContext,
    PROJECT_MANAGER_AGENT_NAME,
    memory,
  );
  if (reply === null) {
    return chatFailed();
  }
  return {
    status: 200,
    body: {
      message: reply,
      agentName: PROJECT_MANAGER_AGENT_NAME,
      correlationId,
    },
  };
};
