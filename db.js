const bcrypt = require("bcryptjs");
const { getDb, toObjectId } = require("./mongo");

// Users (customer accounts + the seeded admin) live in the `users` collection.
// email is stored lower-cased and used as the unique key.

async function users() {
  return (await getDb()).collection("users");
}

async function ensureIndexes() {
  await (await users()).createIndex({ email: 1 }, { unique: true });
}

function withId(user) {
  if (!user) return null;
  return { ...user, id: String(user._id) };
}

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

async function findByEmail(email) {
  return withId(await (await users()).findOne({ email: normEmail(email) }));
}

async function findById(id) {
  const _id = toObjectId(id);
  if (!_id) return null;
  return withId(await (await users()).findOne({ _id }));
}

async function createUser({ name, email, password, role = "customer" }) {
  const col = await users();
  const email_ = normEmail(email);
  if (await col.findOne({ email: email_ })) {
    throw new Error("An account with that email already exists.");
  }
  const doc = {
    name: String(name).trim(),
    email: email_,
    passwordHash: bcrypt.hashSync(password, 10),
    role,
    createdAt: new Date().toISOString(),
    wishlist: [],
  };
  const { insertedId } = await col.insertOne(doc);
  return withId({ ...doc, _id: insertedId });
}

function verifyPassword(user, password) {
  return bcrypt.compareSync(password, user.passwordHash);
}

function toPublicUser(user) {
  if (!user) return null;
  const { passwordHash, _id, ...pub } = user;
  return { ...pub, id: String(_id || user.id) };
}

async function allUsersPublic() {
  const list = await (await users()).find({ role: { $ne: "admin" } }).toArray();
  return list.map((u) => toPublicUser(withId(u)));
}

async function toggleWishlist(userId, productSlug) {
  const _id = toObjectId(userId);
  if (!_id) return null;
  const col = await users();
  const user = await col.findOne({ _id });
  if (!user) return null;
  const wishlist = user.wishlist || [];
  const idx = wishlist.indexOf(productSlug);
  if (idx === -1) wishlist.push(productSlug);
  else wishlist.splice(idx, 1);
  await col.updateOne({ _id }, { $set: { wishlist } });
  return wishlist;
}

// Create the built-in admin account once, if it isn't there yet.
async function ensureAdmin({ username, password }) {
  const col = await users();
  const existing = await col.findOne({ email: normEmail(username) });
  if (existing) {
    if (existing.role !== "admin") {
      await col.updateOne({ _id: existing._id }, { $set: { role: "admin" } });
    }
    return withId(existing);
  }
  const doc = {
    name: "Administrator",
    email: normEmail(username),
    passwordHash: bcrypt.hashSync(password, 10),
    role: "admin",
    createdAt: new Date().toISOString(),
    wishlist: [],
  };
  const { insertedId } = await col.insertOne(doc);
  console.log(`Seeded admin account "${username}" into MongoDB.`);
  return withId({ ...doc, _id: insertedId });
}

module.exports = {
  ensureIndexes,
  findByEmail,
  findById,
  createUser,
  verifyPassword,
  toPublicUser,
  allUsersPublic,
  toggleWishlist,
  ensureAdmin,
};
