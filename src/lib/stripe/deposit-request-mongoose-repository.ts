import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import { getDepositRequestModel } from "./deposit-request-model";
import {
  DEPOSIT_REQUEST_TRANSITIONS,
  DepositRequestConflictError,
  type DepositRequestRepository,
} from "./deposit-request-repository";
import {
  depositRequestCreateRecordSchema,
  type DepositRequest,
} from "./deposit-request-schemas";

const DUPLICATE_KEY = 11000;

const toDepositRequest = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  gateId: string;
  sessionId: string;
  url: string;
  amount: number;
  currency: string;
  status: DepositRequest["status"];
  createdAt: Date;
  expiresAt?: Date | null;
}): DepositRequest => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  projectId: doc.projectId,
  gateId: doc.gateId,
  sessionId: doc.sessionId,
  url: doc.url,
  amount: doc.amount,
  currency: "usd",
  status: doc.status,
  createdAt: doc.createdAt.toISOString(),
  ...(doc.expiresAt ? { expiresAt: doc.expiresAt.toISOString() } : {}),
});

// One compare-and-set: of two concurrent calls only one matches a starting status.
// https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
const transition = async (
  sessionId: string,
  to: keyof typeof DEPOSIT_REQUEST_TRANSITIONS,
): Promise<DepositRequest | null> => {
  const doc = await getDepositRequestModel()
    .findOneAndUpdate(
      { sessionId, status: { $in: [...DEPOSIT_REQUEST_TRANSITIONS[to]] } },
      { $set: { status: to } },
      { returnDocument: "after" },
    )
    .exec();
  return doc ? toDepositRequest(doc) : null;
};

export const createMongooseDepositRequestRepository =
  (): DepositRequestRepository => ({
    ready: () => ensureModelIndexes(getDepositRequestModel()),
    create: async (input) => {
      // Update validators do not run on $setOnInsert, so validate here:
      // https://mongoosejs.com/docs/validation.html#update-validators-only-run-for-some-operations
      const record = depositRequestCreateRecordSchema.parse(input);
      const { tenantId, gateId, ...rest } = record;
      const model = getDepositRequestModel();
      // The unique indexes are what make the upsert safe against a concurrent create.
      await ensureModelIndexes(model);
      // https://mongoosejs.com/docs/tutorials/findoneandupdate.html#upsert
      const upsert = () =>
        model
          .findOneAndUpdate(
            { tenantId, gateId },
            { $setOnInsert: { ...rest, status: "open" } },
            { upsert: true, returnDocument: "after" },
          )
          .exec();
      let doc: Awaited<ReturnType<typeof upsert>> | null;
      try {
        doc = await upsert();
      } catch (error) {
        // A concurrent create of the same gate won the insert, or the session
        // already belongs to another gate.
        if ((error as { code?: number }).code !== DUPLICATE_KEY) throw error;
        doc = await model.findOne({ tenantId, gateId }).exec();
      }
      if (!doc || doc.sessionId !== record.sessionId) {
        throw new DepositRequestConflictError();
      }
      return toDepositRequest(doc);
    },
    getBySessionId: async (sessionId) => {
      const doc = await getDepositRequestModel().findOne({ sessionId }).exec();
      return doc ? toDepositRequest(doc) : null;
    },
    listByProject: async (tenantId, projectId) => {
      const docs = await getDepositRequestModel()
        .find({ tenantId, projectId })
        .sort({ createdAt: -1, _id: -1 })
        .exec();
      return docs.map(toDepositRequest);
    },
    markPaid: (sessionId) => transition(sessionId, "paid"),
    markProcessing: (sessionId) => transition(sessionId, "processing"),
    markFailed: (sessionId) => transition(sessionId, "failed"),
  });
