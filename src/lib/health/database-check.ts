import mongoose from "mongoose";
import { connectMongo } from "@/lib/db/mongodb";

/**
 * One round trip that reads and writes nothing, builds no index and touches no
 * model. `ping` is a no-op that answers even while the server is write-locked,
 * and MongoDB's privilege reference names no action for it, so it asks nothing
 * of the app's database user beyond signing in:
 * https://www.mongodb.com/docs/manual/reference/command/ping/
 * https://www.mongodb.com/docs/manual/reference/privilege-actions/
 */
export const pingDatabase = async (): Promise<void> => {
  await connectMongo();
  // connectMongo returns at once while another caller's connect is still in
  // flight; asPromise waits for that same attempt and rejects if it failed:
  // https://mongoosejs.com/docs/api/connection.html#Connection.prototype.asPromise()
  const { db } = await mongoose.connection.asPromise();
  if (!db) {
    throw new Error("The MongoDB connection has no database handle");
  }
  await db.command({ ping: 1 });
};
