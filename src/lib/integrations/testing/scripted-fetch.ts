import type { IntegrationFetch } from "../http";

/**
 * Test-only. A fetch that answers from a script and records what it was asked,
 * so adapter tests can assert the exact request a real service would receive
 * without any network. Runtime code must never import this file.
 */

export type RecordedRequest = {
  url: string;
  method: string;
  /** Header names are lower-cased. */
  headers: Record<string, string>;
  body: string | undefined;
  /** The body parsed as JSON, or undefined when it is not JSON. */
  json: unknown;
};

export type ScriptedResponse =
  | { status?: number; json?: unknown; text?: string; headers?: Record<string, string> }
  | Error;

export type ScriptedStep =
  | ScriptedResponse
  | ((request: RecordedRequest) => ScriptedResponse | Promise<ScriptedResponse>);

export type ScriptedFetch = {
  fetch: IntegrationFetch;
  requests: RecordedRequest[];
  /** Steps not yet consumed. Assert this is 0 to prove every call was made. */
  remaining: () => number;
};

const toHeaderRecord = (headers: RequestInit["headers"]): Record<string, string> => {
  const record: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
};

const tryParse = (body: string | undefined): unknown => {
  if (body === undefined) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

export const createScriptedFetch = (steps: ScriptedStep[]): ScriptedFetch => {
  const queue = [...steps];
  const requests: RecordedRequest[] = [];

  const fetch: IntegrationFetch = async (input, init) => {
    const body = typeof init.body === "string" ? init.body : undefined;
    const request: RecordedRequest = {
      url: input,
      method: init.method ?? "GET",
      headers: toHeaderRecord(init.headers),
      body,
      json: tryParse(body),
    };
    requests.push(request);

    const step = queue.shift();
    if (step === undefined) {
      throw new Error(
        `Unscripted request #${requests.length}: ${request.method} ${request.url}`,
      );
    }

    const scripted = typeof step === "function" ? await step(request) : step;
    if (scripted instanceof Error) {
      throw scripted;
    }

    const text =
      scripted.text ??
      (scripted.json === undefined ? "" : JSON.stringify(scripted.json));
    return new Response(text.length === 0 ? null : text, {
      status: scripted.status ?? 200,
      headers: {
        ...(scripted.json === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...scripted.headers,
      },
    });
  };

  return { fetch, requests, remaining: () => queue.length };
};
