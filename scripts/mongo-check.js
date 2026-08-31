/**
 * Standalone MongoDB connectivity check.
 *   node scripts/mongo-check.js
 *
 * Reads MONGODB_URI / MONGODB_DB from .env. If the URI is a mongodb+srv://
 * string and the SRV DNS lookup fails on the system resolver (common behind
 * some routers / VPNs / security suites), it retries once with public DNS
 * servers so you can tell a DNS problem apart from a credentials problem.
 */
require("dotenv").config({ quiet: true });

const dns = require("dns");
const { MongoClient } = require("mongodb");

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "test";

if (!uri) {
  console.error("✗ MONGODB_URI is not set in .env");
  process.exit(1);
}

const redacted = uri.replace(/\/\/([^@]+)@/, "//<user:pass>@");
console.log("URI :", redacted);
console.log("DB  :", dbName);
console.log("");

async function srvResolves(host) {
  return new Promise((resolve) => {
    dns.resolveSrv(`_mongodb._tcp.${host}`, (err) => resolve(!err));
  });
}

async function tryConnect(label) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 12000 });
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.command({ ping: 1 });
    const status = await client.db("admin").command({ connectionStatus: 1 });
    const users = status.authInfo.authenticatedUsers.map((u) => u.user).join(", ") || "(none)";
    const roles = status.authInfo.authenticatedUserRoles.map((r) => r.role).join(", ") || "(none)";
    const cols = await db.listCollections().toArray();
    console.log(`✓ ${label}: connected + authenticated`);
    console.log(`  user  : ${users}`);
    console.log(`  roles : ${roles}`);
    console.log(`  ${dbName} collections: ${cols.length ? cols.map((c) => c.name).join(", ") : "(none yet)"}`);
    return true;
  } catch (err) {
    console.log(`✗ ${label}: ${err.name} - ${err.message}`);
    return false;
  } finally {
    await client.close();
  }
}

(async () => {
  const isSrv = uri.startsWith("mongodb+srv://");

  if (isSrv) {
    const host = uri.split("@")[1].split("/")[0].split("?")[0];
    const ok = await srvResolves(host);
    if (!ok) {
      console.log("⚠ System DNS cannot resolve the SRV record for this cluster.");
      console.log("  Falling back to public DNS (8.8.8.8 / 1.1.1.1) for this check...\n");
      dns.setServers(["8.8.8.8", "1.1.1.1", ...dns.getServers()]);
    }
  }

  const success = await tryConnect(isSrv ? "mongodb+srv" : "mongodb");
  if (!success) {
    console.log("\nIf auth failed: check the username/password and Atlas > Network Access IP allowlist.");
    console.log("If it timed out on SRV: your network blocks DNS SRV lookups — use the non-SRV");
    console.log("connection string from Atlas (Connect > Drivers > 'Node.js 2.2.12 or earlier').");
    process.exit(1);
  }
  console.log("\n✅ MongoDB connection works.");
})();
