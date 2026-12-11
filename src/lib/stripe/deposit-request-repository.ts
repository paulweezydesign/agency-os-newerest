import { randomUUID } from "node:crypto";
import {
  depositRequestCreateRecordSchema,
  type DepositRequest,
  type DepositRequestStatus,
} from "./deposit-request-schemas";

export type DepositRequestCreateRecord = Omit<
  DepositRequest,
  "id" | "status" | "createdAt"
>;

/** A Checkout Session id is already stored, for another gate or another session of this gate. */
export class DepositRequestConflictError extends Error {
  constructor() {
    super("A different Deposit request is already stored for this gate or Checkout Session");
    this.name = "DepositRequestConflictError";
  }
}

export type DepositRequestRepository = {
  /**
   * Resolves once the store's indexes exist, so it can enforce one request
   * per gate and per session. Approval waits for it before Stripe is called.
   * It does not promise that `create` will succeed: a write that fails after
   * Stripe answered leaves the gate unknown with the session's reference.
   */
  ready: () => Promise<void>;
  /**
   * Stores an `open` Deposit request. Idempotent per Tenant and gate: storing
   * the same Checkout Session again returns the stored request unchanged.
   */
  create: (input: DepositRequestCreateRecord) => Promise<DepositRequest>;
  /**
   * Not scoped to a Tenant: the Stripe webhook knows only the session id, and
   * the Tenant comes from the stored request.
   */
  getBySessionId: (sessionId: string) => Promise<DepositRequest | null>;
  /** Newest first. */
  listByProject: (tenantId: string, projectId: string) => Promise<DepositRequest[]>;
  /**
   * Moves an `open`, `processing` or `failed` request to `paid`; null when it
   * is unknown or already paid. Stripe confirming the payment outranks an
   * earlier failure, so the request matches the Project's credit.
   */
  markPaid: (sessionId: string) => Promise<DepositRequest | null>;
  /** Moves an `open` request to `processing`; null when it is unknown or has moved on. */
  markProcessing: (sessionId: string) => Promise<DepositRequest | null>;
  /**
   * Moves a `processing` request to `failed`, or an `open` one whose completed
   * event has not arrived yet; null when it is unknown, paid or already failed.
   */
  markFailed: (sessionId: string) => Promise<DepositRequest | null>;
};

/** The statuses each transition may start from. */
export const DEPOSIT_REQUEST_TRANSITIONS = {
  paid: ["open", "processing", "failed"],
  processing: ["open"],
  failed: ["open", "processing"],
} as const satisfies Record<string, readonly DepositRequestStatus[]>;

/** Test double beside the port. Runtime code uses the Mongoose repository. */
export const createInMemoryDepositRequestRepository =
  (): DepositRequestRepository => {
    const requests: DepositRequest[] = [];

    const transition = (
      sessionId: string,
      to: keyof typeof DEPOSIT_REQUEST_TRANSITIONS,
    ): DepositRequest | null => {
      const from: readonly DepositRequestStatus[] = DEPOSIT_REQUEST_TRANSITIONS[to];
      const request = requests.find(
        (entry) => entry.sessionId === sessionId && from.includes(entry.status),
      );
      if (!request) return null;
      request.status = to;
      return structuredClone(request);
    };

    return {
      ready: async () => undefined,
      create: async (input) => {
        const record = depositRequestCreateRecordSchema.parse(input);
        const existing = requests.find(
          (request) =>
            request.tenantId === record.tenantId && request.gateId === record.gateId,
        );
        if (existing) {
          if (existing.sessionId !== record.sessionId) {
            throw new DepositRequestConflictError();
          }
          return structuredClone(existing);
        }
        if (requests.some((request) => request.sessionId === record.sessionId)) {
          throw new DepositRequestConflictError();
        }
        const created: DepositRequest = {
          ...record,
          id: randomUUID(),
          status: "open",
          createdAt: new Date().toISOString(),
        };
        requests.push(created);
        return structuredClone(created);
      },
      getBySessionId: async (sessionId) =>
        structuredClone(
          requests.find((request) => request.sessionId === sessionId) ?? null,
        ),
      // Reversed first so that requests created in the same millisecond stay newest first.
      listByProject: async (tenantId, projectId) =>
        [...requests]
          .reverse()
          .filter(
            (request) =>
              request.tenantId === tenantId && request.projectId === projectId,
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((request) => structuredClone(request)),
      markPaid: async (sessionId) => transition(sessionId, "paid"),
      markProcessing: async (sessionId) => transition(sessionId, "processing"),
      markFailed: async (sessionId) => transition(sessionId, "failed"),
    };
  };
