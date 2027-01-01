// Proves the MongoDB named by MONGODB_URI accepts transactions: locally a
// single-member replica set (`npm run db:up`), in production a replica set or
// sharded cluster. A standalone mongod refuses transactions, and the app's
// writes (agent runs, the job kickoff, the worker queue) would then fail in
// ways the unit tests without a database cannot catch.
//
//   MONGODB_URI=mongodb://127.0.0.1:27017/agencyos?directConnection=true npm run db:check
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI;

if (!uri) {
  console.error("Set MONGODB_URI, for example mongodb://127.0.0.1:27017/agencyos?directConnection=true");
  process.exit(2);
}

const fail = (message) => {
  console.error(`db:check failed: ${message}`);
  process.exit(1);
};

try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  const admin = mongoose.connection.db.admin();
  const hello = await admin.command({ hello: 1 });
  if (!hello.isWritablePrimary) {
    fail(
      "this server is not a writable primary. Connect with directConnection=true to one replica-set member, or use a connection string that names the replica set.",
    );
  }
  if (!hello.setName) {
    fail(
      "this server is a standalone mongod (no replica-set name). Transactions need a replica set: start one with `npm run db:up`, or point MONGODB_URI at a replica-set member.",
    );
  }

  const { version } = await admin.command({ buildInfo: 1 });
  const collection = mongoose.connection.db.collection("db-check");
  // Create the collection outside the transaction, so the transaction only writes.
  await collection.insertOne({ probe: "setup" });
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const probe = new Date().toISOString();
      await collection.insertOne({ probe }, { session });
      const found = await collection.findOne({ probe }, { session });
      if (!found) throw new Error("the document written inside the transaction was not visible to it");
    });
  } finally {
    await session.endSession();
  }
  await collection.drop();

  console.log(
    `MONGODB_URI accepts transactions (MongoDB ${version}, replica set ${hello.setName}, writable primary).`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await mongoose.disconnect();
}
