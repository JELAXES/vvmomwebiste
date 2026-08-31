const { getDb, toObjectId } = require("./mongo");

// Contact-form submissions live in the `messages` collection.

async function messages() {
  return (await getDb()).collection("messages");
}

function withId(m) {
  return m ? { ...m, id: String(m._id) } : m;
}

async function readAll() {
  const list = await (await messages()).find().sort({ createdAt: -1 }).toArray();
  return list.map(withId);
}

async function addMessage({ name, email, subject, message }) {
  await (await messages()).insertOne({
    name,
    email,
    subject,
    message,
    createdAt: new Date().toISOString(),
    read: false,
  });
}

async function markRead(id) {
  const _id = toObjectId(id);
  if (!_id) return;
  await (await messages()).updateOne({ _id }, { $set: { read: true } });
}

async function remove(id) {
  const _id = toObjectId(id);
  if (!_id) return;
  await (await messages()).deleteOne({ _id });
}

module.exports = { readAll, addMessage, markRead, remove };
