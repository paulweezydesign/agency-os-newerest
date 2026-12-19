import { connectMongo } from "@/lib/db/mongodb";
import type { EvalScoreStore } from "./eval-run-store";

/**
 * Opens Mastra's MongoDB storage on the app's database, the same way the
 * client pipeline does, hands its scores domain to the work, then closes it.
 */
export const withEvalScoreStore = async <T>(work: (store: EvalScoreStore) => Promise<T>): Promise<T> => {
  const { MongoDBStore } = await import("@mastra/mongodb");
  const { default: mongoose } = await import("mongoose");
  await connectMongo();
  const storage = new MongoDBStore({
    id: "agencyos-evals-mongo",
    uri: process.env.MONGODB_URI!,
    dbName: mongoose.connection.db!.databaseName,
  });
  try {
    const scores = await storage.getStore("scores");
    if (!scores) throw new Error("Mastra storage has no scores domain");
    // Only the scores domain: its collection and indexes, not every Mastra domain's.
    await scores.init();
    return await work(scores);
  } finally {
    await storage.close();
  }
};
