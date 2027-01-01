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
    col("safe").createIndex({ owner: 1, createdAt: -1 }),
  ]);
  return database;
}
const col = (name) => database.collection(name);
// Everything in this cluster counts toward its limit, so add up every database we're allowed to see.
async function size() {
  let names = [database.databaseName]; try { names = (await client.db("admin").admin().listDatabases({ nameOnly: true })).databases.map(d => d.name).filter(n => !["admin", "local", "config"].includes(n)); } catch (_) { /* not allowed: count our own */ }
  let sum = 0; for (const n of names) { try { const s = await client.db(n).stats(); sum += s.dataSize + s.indexSize; } catch (e) { if (n === database.databaseName) throw e; } } return sum;
}
const close = async () => { if (client) await client.close(); client = database = undefined; };
module.exports = { connect, col, size, close };
