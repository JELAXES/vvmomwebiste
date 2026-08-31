/**
 * Shared MongoDB connection helper.
 *
 * Nothing in the app reads/writes Mongo yet — data still lives in data/*.json.
 * This module just gives you a ready, pooled client for when you start migrating:
 *
 *   const { getDb } = require("./mongo");
 *   const db = await getDb();
 *   await db.collection("products").find().toArray();
 *
 * It also works around networks that block DNS SRV lookups (so mongodb+srv://
 * strings resolve) by falling back to public DNS resolvers.
 */
const dns = require("dns");
const { MongoClient, ObjectId } = require("mongodb");

const URI = process.env.MONGODB_URI || "";
const DB_NAME = process.env.MONGODB_DB || "test";

let clientPromise = null;

function srvResolves(host) {
  return new Promise((resolve) => {
    dns.resolveSrv(`_mongodb._tcp.${host}`, (err) => resolve(!err));
  });
}

async function ensureSrvDns() {
  if (!URI.startsWith("mongodb+srv://")) return;
  const host = URI.split("@")[1].split("/")[0].split("?")[0];
  if (await srvResolves(host)) return;
  // System resolver won't answer SRV queries — prepend public resolvers.
  const current = dns.getServers();
  dns.setServers([...new Set(["8.8.8.8", "1.1.1.1", ...current])]);
}

async function connect() {
  if (!URI) throw new Error("MONGODB_URI is not set (see .env)");
  await ensureSrvDns();
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 12000 });
  await client.connect();
  return client;
}

function getClient() {
  if (!clientPromise) {
    clientPromise = connect().catch((err) => {
      clientPromise = null; // let the next call retry
      throw err;
    });
  }
  return clientPromise;
}

async function getDb(name = DB_NAME) {
  const client = await getClient();
  return client.db(name);
}

/** One-shot connectivity probe used at boot; never throws. */
async function ping() {
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    return { ok: true, db: DB_NAME };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Coerce a hex string / ObjectId into an ObjectId, or null if it isn't valid. */
function toObjectId(id) {
  if (id instanceof ObjectId) return id;
  try {
    return new ObjectId(String(id));
  } catch {
    return null;
  }
}

const isEnabled = Boolean(URI);

module.exports = { getClient, getDb, ping, toObjectId, ObjectId, isEnabled, DB_NAME };
