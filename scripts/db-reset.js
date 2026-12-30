/**
 * Wipe all app data from MongoDB, keeping the seeded admin account.
 *   node scripts/db-reset.js          (prompts nothing — clears customers, messages,
 *                                      product overrides, category renames, pieces and
 *                                      photos added from the admin panel, sessions)
 *   node scripts/db-reset.js --all    (also removes the admin account)
 *
 * Useful after local testing so the database starts clean.
 * Orders are never deleted here: they are the shop's record of real payments.
 */
require("dotenv").config({ quiet: true });

const { getDb } = require("../mongo");

const dropAdmin = process.argv.includes("--all");

(async () => {
  const db = await getDb();

  const userFilter = dropAdmin ? {} : { role: { $ne: "admin" } };
  const results = {
    users: (await db.collection("users").deleteMany(userFilter)).deletedCount,
    messages: (await db.collection("messages").deleteMany({})).deletedCount,
    productOverrides: (await db.collection("productOverrides").deleteMany({})).deletedCount,
    categoryRenames: (await db.collection("categoryRenames").deleteMany({})).deletedCount,
    customProducts: (await db.collection("customProducts").deleteMany({})).deletedCount,
    media: (await db.collection("media").deleteMany({})).deletedCount,
    sessions: (await db.collection("sessions").deleteMany({})).deletedCount,
  };

  console.log("Removed:");
  for (const [k, v] of Object.entries(results)) console.log(`  ${k}: ${v}`);

  const left = await db.collection("users").find().toArray();
  console.log(`Users remaining: ${left.map((u) => `${u.email} (${u.role || "customer"})`).join(", ") || "(none)"}`);

  process.exit(0);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
