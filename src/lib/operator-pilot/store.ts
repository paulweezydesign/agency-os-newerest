import mongoose from "mongoose";
import { pilotEnabled, type PilotEnv } from "./config";
import type { Lead, LeadSummary } from "./pilot";
import { PilotFault } from "./report";

/** Pilot storage is misconfigured or unreachable. The message never includes the connection string. */
export class PilotStorageError extends PilotFault {
  override name = "PilotStorageError";
}

type Doc = Omit<Lead, "id"> & { _id: string };
export interface PilotStore {
  list(tenant: string): Promise<LeadSummary[]>;
  get(tenant: string, id: string): Promise<Lead | null>;
  insert(lead: Lead): Promise<boolean>;
  replace(lead: Lead, expectedVersion: number): Promise<boolean>;
}

const databaseName = (uri: string) => new mongoose.mongo.MongoClient(uri).options.dbName;
export const pilotConfig = (env: PilotEnv = process.env) => {
  if (!pilotEnabled(env)) throw new PilotStorageError("Operator pilot disabled");
  const core = env.MONGODB_URI;
  if (!core) throw new PilotStorageError("The core database configuration is required");
  const dedicated = env.AGENCYOS_OPERATOR_PILOT_MONGODB_URI;
  const rehearsalName = env.AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB;
  if (dedicated && rehearsalName) throw new PilotStorageError("Configure only one pilot database mode");

  // Reuse the existing connection only for an explicitly named synthetic
  // Preview. Do not rewrite the URI: that could change the authentication DB.
  if (rehearsalName !== undefined) {
    if (!/^agencyos_pilot_pr[1-9][0-9]{0,8}$/.test(rehearsalName)
      || env.NODE_ENV !== "production"
      || env.VERCEL_ENV !== "preview"
      || (env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== "preview")
      || env.AGENCYOS_ENABLE_DEMO_AUTH === "true"
      || env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS === "true"
      || rehearsalName.toLowerCase() === databaseName(core)?.toLowerCase()) {
      throw new PilotStorageError("Shared rehearsal requires a distinct PR database and authenticated synthetic Preview");
    }
    return { uri: core, name: rehearsalName };
  }

  const name = dedicated ? databaseName(dedicated) : undefined;
  if (!dedicated || !name || !/^agencyos_pilot_[a-z0-9_]{1,35}$/.test(name)
    || name.toLowerCase() === databaseName(core)?.toLowerCase()) {
    throw new PilotStorageError("The pilot requires an explicit agencyos_pilot_* database distinct from the core database");
  }
  return { uri: dedicated, name };
};

const fromDoc = ({ _id, ...doc }: Doc): Lead => ({ id: _id, ...doc });
const toDoc = ({ id, ...lead }: Lead): Doc => ({ _id: id, ...lead });

export const mongoPilotStore = (collection: mongoose.mongo.Collection<Doc>): PilotStore => ({
  async list(tenantId) {
    const rows = await collection.find<Pick<Doc, "_id" | "name" | "assessment" | "updatedAt">>({ tenantId }, {
      projection: { _id: 1, name: 1, assessment: 1, updatedAt: 1 },
    }).sort({ updatedAt: -1, _id: 1 }).limit(50).toArray();
    return rows.map(({ _id: id, ...row }) => ({ id, ...row }));
  },
  async get(tenantId, id) {
    const doc = await collection.findOne({ _id: id, tenantId });
    return doc ? fromDoc(doc) : null;
  },
  async insert(lead) {
    try {
      await collection.insertOne(toDoc(lead));
      return true;
    } catch (error) {
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) return false;
      throw error;
    }
  },
  async replace(lead, version) {
    const result = await collection.replaceOne({ _id: lead.id, tenantId: lead.tenantId, version }, toDoc(lead));
    return result.matchedCount === 1;
  },
});

let storePromise: Promise<PilotStore> | undefined;
export const getPilotStore = async (): Promise<PilotStore> => {
  const { uri, name } = pilotConfig();
  if (!storePromise) {
    const client = new mongoose.mongo.MongoClient(uri, {
      maxPoolSize: 5, serverSelectionTimeoutMS: 4000,
      readPreference: "primary", readConcern: { level: "majority" },
      writeConcern: { w: "majority", journal: true },
    });
    storePromise = client.connect().then(() => mongoPilotStore(client.db(name).collection<Doc>("operator_leads")))
      .catch(async (cause: unknown) => {
        await client.close().catch(() => undefined);
        storePromise = undefined;
        // Keep the driver error as the cause: the log names its class, never its message.
        throw new PilotStorageError("Pilot database unavailable", { cause });
      });
  }
  return storePromise;
};
