const { MongoClient } = require("mongodb");
const config = require("./config");
let client, database;
async function connect() {
  if (database) return database;
  client = new MongoClient(config.mongoUri, { maxPoolSize: 20, minPoolSize: 2, retryWrites: true, serverSelectionTimeoutMS: 15000 });
  await client.connect();
  database = client.db(config.mongoDb);
  await Promise.all([
    col("messages").createIndex({ roomId: 1, ts: -1 }),
    col("messages").createIndex({ userId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }),
    col("invites").createIndex({ createdAt: -1 }),
  ]);
  return database;
}
const col = (name) => database.collection(name);
const close = async () => { if (client) await client.close(); client = database = undefined; };
module.exports = { connect, col, close };
