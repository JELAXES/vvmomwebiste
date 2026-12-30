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

/** Remember a signed-in customer's phone and delivery address for their next checkout. */
async function saveContact(userId, { phone, address }) {
  const _id = toObjectId(userId);
  if (!_id) return;
  await (await users()).updateOne({ _id }, { $set: { contact: { phone, address }, contactUpdatedAt: new Date().toISOString() } });
}

// Create the admin account once, if it isn't there yet. When ADMIN_PASSWORD is set
// in the environment it is the source of truth, so the stored hash follows it.
async function ensureAdmin({ username, password, syncPassword = false }) {
  const col = await users();
  const existing = await col.findOne({ email: normEmail(username) });
  if (existing) {
    const set = {};
    if (existing.role !== "admin") set.role = "admin";
    if (syncPassword && !bcrypt.compareSync(password, existing.passwordHash)) {
      set.passwordHash = bcrypt.hashSync(password, 10);
    }
    if (Object.keys(set).length) await col.updateOne({ _id: existing._id }, { $set: set });
    return withId({ ...existing, ...set });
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

/** Remove the admin role from old admin accounts once the admin email changes. */
async function demoteOtherAdmins(keepEmail) {
  await (await users()).updateMany(
    { role: "admin", email: { $ne: normEmail(keepEmail) } },
    { $set: { role: "customer" } }
  );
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
  saveContact,
  ensureAdmin,
  demoteOtherAdmins,
};
