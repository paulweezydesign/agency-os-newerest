import { randomUUID } from "node:crypto";
import {
  depositRequestCreateRecordSchema,
  type DepositRequest,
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
  /** Moves an `open` request to `paid`; null when it is unknown or already paid. */
  markPaid: (sessionId: string) => Promise<DepositRequest | null>;
};

/** Test double beside the port. Runtime code uses the Mongoose repository. */
export const createInMemoryDepositRequestRepository =
  (): DepositRequestRepository => {
    const requests: DepositRequest[] = [];

    return {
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
      markPaid: async (sessionId) => {
        const request = requests.find(
          (entry) => entry.sessionId === sessionId && entry.status === "open",
        );
        if (!request) return null;
        request.status = "paid";
        return structuredClone(request);
      },
    };
  };
