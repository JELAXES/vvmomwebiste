const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const DATA_DIR = path.join(__dirname, "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

function readUsers() {
  if (!fs.existsSync(USERS_FILE)) return [];
  const raw = fs.readFileSync(USERS_FILE, "utf-8").trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

function writeUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), "utf-8");
}

function findByEmail(email) {
  const users = readUsers();
  return users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
}

function findById(id) {
  const users = readUsers();
  return users.find((u) => u.id === id);
}

function createUser({ name, email, password }) {
  const users = readUsers();
  if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
    throw new Error("An account with that email already exists.");
  }
  const passwordHash = bcrypt.hashSync(password, 10);
  const user = {
    id: crypto.randomUUID(),
    name,
    email,
    passwordHash,
    createdAt: new Date().toISOString(),
    wishlist: [],
  };
  users.push(user);
  writeUsers(users);
  return user;
}

function verifyPassword(user, password) {
  return bcrypt.compareSync(password, user.passwordHash);
}

function toPublicUser(user) {
  if (!user) return null;
  const { passwordHash, ...pub } = user;
  return pub;
}

function allUsersPublic() {
  return readUsers().map(toPublicUser);
}

function toggleWishlist(userId, productSlug) {
  const users = readUsers();
  const user = users.find((u) => u.id === userId);
  if (!user) return null;
  user.wishlist = user.wishlist || [];
  const idx = user.wishlist.indexOf(productSlug);
  if (idx === -1) user.wishlist.push(productSlug);
  else user.wishlist.splice(idx, 1);
  writeUsers(users);
  return user.wishlist;
}

module.exports = {
  readUsers,
  findByEmail,
  findById,
  createUser,
  verifyPassword,
  toPublicUser,
  allUsersPublic,
  toggleWishlist,
};
