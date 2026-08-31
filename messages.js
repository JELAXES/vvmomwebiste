const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const FILE = path.join(__dirname, "data", "messages.json");

function readAll() {
  if (!fs.existsSync(FILE)) return [];
  const raw = fs.readFileSync(FILE, "utf-8").trim();
  return raw ? JSON.parse(raw) : [];
}

function writeAll(msgs) {
  fs.writeFileSync(FILE, JSON.stringify(msgs, null, 2), "utf-8");
}

function addMessage({ name, email, subject, message }) {
  const msgs = readAll();
  msgs.unshift({
    id: crypto.randomUUID(),
    name,
    email,
    subject,
    message,
    createdAt: new Date().toISOString(),
    read: false,
  });
  writeAll(msgs);
}

function markRead(id) {
  const msgs = readAll();
  const m = msgs.find((x) => x.id === id);
  if (m) {
    m.read = true;
    writeAll(msgs);
  }
}

module.exports = { readAll, addMessage, markRead };
