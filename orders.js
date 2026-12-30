const crypto = require("crypto");
const mongo = require("./mongo");

// Order records (`orders` collection). One document per checkout attempt:
//   { orderNumber, razorpayOrderId, amount (paise), currency, kind: "cart" | "test",
//     items: [{ slug, name, price, qty, image, category }],
//     customer: { name, email, phone, address: { line1, line2, city, state, pincode }, note },
//     userId, status: "created" | "paid" | "failed", paymentId, paidAt,
//     fulfillment: "new" | "packed" | "shipped" | "delivered" | "cancelled", adminNote, createdAt }
// Writes are best-effort: a database outage must never block a customer's payment.
// The customer's details are also sent to Razorpay as order notes, so they're never lost.

const FULFILLMENT = [
  { id: "new", label: "New" },
  { id: "packed", label: "Packed" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
  { id: "cancelled", label: "Cancelled" },
];
const FULFILLMENT_IDS = new Set(FULFILLMENT.map((f) => f.id));

const STATUS_LABELS = { created: "Awaiting payment", paid: "Paid", failed: "Payment failed" };

const INDIAN_STATES = [
  "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar",
  "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa",
  "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka",
  "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya",
  "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu",
  "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
];
const STATE_SET = new Set(INDIAN_STATES);

async function col() {
  return (await mongo.getDb()).collection("orders");
}

let dbReady = mongo.isEnabled;
function setDbReady(ready) {
  dbReady = Boolean(ready);
}

async function bestEffort(label, fn) {
  if (!dbReady) return null;
  try {
    return await fn(await col());
  } catch (err) {
    console.error(`Order ${label} not recorded:`, err.message);
    return null;
  }
}

/** Short, human-friendly order number, e.g. RD-261228-7KQ2. */
function newOrderNumber(date = new Date()) {
  const ymd = date.toISOString().slice(2, 10).replace(/-/g, "");
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let tail = "";
  for (const b of crypto.randomBytes(4)) tail += alphabet[b % alphabet.length];
  return `RD-${ymd}-${tail}`;
}

// ---------- Checkout details ----------

function clean(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Indian mobiles become +91XXXXXXXXXX; other numbers must be in +<country> form. */
function normalizePhone(raw) {
  const s = String(raw || "").trim();
  const digits = s.replace(/[^\d]/g, "");
  if (!digits) return null;
  if (s.startsWith("+") && !s.startsWith("+91")) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }
  let local = digits;
  if (local.length === 12 && local.startsWith("91")) local = local.slice(2);
  else if (local.length === 11 && local.startsWith("0")) local = local.slice(1);
  return /^[6-9]\d{9}$/.test(local) ? `+91${local}` : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Validate the checkout form. Returns { value, errors } (errors keyed by field). */
function validateCustomer(input) {
  const src = input || {};
  const errors = {};
  const value = {
    name: clean(src.name, 80),
    email: clean(src.email, 120).toLowerCase(),
    phone: clean(src.phone, 20),
    address: {
      line1: clean(src.line1, 160),
      line2: clean(src.line2, 160),
      city: clean(src.city, 60),
      state: clean(src.state, 60),
      pincode: clean(src.pincode, 10).replace(/\s/g, ""),
    },
    note: clean(src.note, 300),
  };

  if (value.name.length < 2) errors.name = "Enter your full name.";
  if (!EMAIL_RE.test(value.email)) errors.email = "Enter a valid email address.";
  const phone = normalizePhone(value.phone);
  if (!phone) errors.phone = "Enter a valid 10-digit mobile number.";
  else value.phone = phone;
  if (value.address.line1.length < 5) errors.line1 = "Enter your house / flat number and street.";
  if (value.address.city.length < 2) errors.city = "Enter your city.";
  if (!STATE_SET.has(value.address.state)) errors.state = "Choose your state.";
  if (!/^[1-9]\d{5}$/.test(value.address.pincode)) errors.pincode = "Enter a 6-digit PIN code.";

  return { value, errors };
}

function formatAddress(customer) {
  const a = (customer && customer.address) || {};
  return [a.line1, a.line2, a.city, a.state && a.pincode ? `${a.state} ${a.pincode}` : a.state || a.pincode]
    .filter(Boolean)
    .join(", ");
}

/** Razorpay notes: max 15 keys, 256 chars each. Keeps contact details with the payment. */
function razorpayNotes(customer, items) {
  const notes = {};
  if (customer) {
    notes.customer_name = customer.name.slice(0, 250);
    notes.customer_phone = customer.phone;
    notes.customer_email = customer.email.slice(0, 250);
    notes.ship_to = formatAddress(customer).slice(0, 250);
    if (customer.note) notes.customer_note = customer.note.slice(0, 250);
  }
  if (items && items.length) {
    notes.items = items.map((i) => `${i.name} x${i.qty}`).join("; ").slice(0, 250);
  }
  return notes;
}

// ---------- Records ----------

function recordOrder(doc) {
  return bestEffort("create", (c) =>
    c.insertOne({ ...doc, status: "created", fulfillment: "new", createdAt: new Date() })
  );
}

/**
 * Mark paid. `snapshot` is the order as it was created; if the create step couldn't be
 * written (database briefly down) the paid order is inserted from it instead.
 */
function markPaid(razorpayOrderId, paymentId, snapshot) {
  // eslint-disable-next-line no-unused-vars
  const { _id, razorpayOrderId: _r, status, paymentId: _p, paidAt, createdAt, ...rest } = snapshot || {};
  return bestEffort("paid", (c) =>
    c.updateOne(
      { razorpayOrderId },
      {
        $set: { status: "paid", paymentId, paidAt: new Date() },
        $setOnInsert: { ...rest, fulfillment: "new", createdAt: new Date() },
      },
      { upsert: true }
    )
  );
}

function markFailed(razorpayOrderId, reason) {
  return bestEffort("failed", (c) =>
    c.updateOne(
      { razorpayOrderId, status: "created" },
      { $set: { status: "failed", failureReason: reason || "", updatedAt: new Date() } }
    )
  );
}

function withId(o) {
  return o ? { ...o, id: String(o._id) } : o;
}

function buildQuery({ status, q } = {}) {
  const query = {};
  if (status === "test") query.kind = "test";
  else if (status && STATUS_LABELS[status]) query.status = status;
  if (status === "open") {
    Object.assign(query, { status: "paid", kind: { $ne: "test" }, fulfillment: { $in: ["new", "packed"] } });
  }
  const needle = String(q || "").trim();
  if (needle) {
    const rx = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [
      { orderNumber: rx },
      { razorpayOrderId: rx },
      { paymentId: rx },
      { "customer.name": rx },
      { "customer.email": rx },
      { "customer.phone": rx },
      { "items.name": rx },
    ];
  }
  return query;
}

async function list(filters = {}, limit = 200) {
  const docs = await (await col()).find(buildQuery(filters)).sort({ createdAt: -1 }).limit(limit).toArray();
  return docs.map(withId);
}

async function counts() {
  const c = await col();
  const [all, paid, created, failed, test, open, revenue] = await Promise.all([
    c.countDocuments({}),
    c.countDocuments({ status: "paid" }),
    c.countDocuments({ status: "created" }),
    c.countDocuments({ status: "failed" }),
    c.countDocuments({ kind: "test" }),
    c.countDocuments({ status: "paid", kind: { $ne: "test" }, fulfillment: { $in: ["new", "packed"] } }),
    c
      .aggregate([
        { $match: { status: "paid", kind: { $ne: "test" }, fulfillment: { $ne: "cancelled" } } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ])
      .toArray(),
  ]);
  return { all, paid, created, failed, test, open, revenuePaise: (revenue[0] && revenue[0].total) || 0 };
}

async function findById(id) {
  const _id = mongo.toObjectId(id);
  if (!_id) return null;
  return withId(await (await col()).findOne({ _id }));
}

async function setFulfillment(id, { fulfillment, adminNote }) {
  const _id = mongo.toObjectId(id);
  if (!_id) return false;
  const set = { fulfillmentUpdatedAt: new Date() };
  if (FULFILLMENT_IDS.has(fulfillment)) set.fulfillment = fulfillment;
  if (adminNote !== undefined) set.adminNote = clean(adminNote, 500);
  const r = await (await col()).updateOne({ _id }, { $set: set });
  return r.matchedCount > 0;
}

/** Paid orders placed while signed in to this account. */
async function forUser(userId) {
  if (!userId || !dbReady) return [];
  try {
    const docs = await (await col())
      .find({ userId: String(userId), status: "paid", kind: { $ne: "test" } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return docs.map(withId);
  } catch (err) {
    console.error("Could not load customer orders:", err.message);
    return [];
  }
}

// ---------- CSV export ----------

function csvCell(v) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "+919876543210" -> "+91 98765 43210" for reading on screen. */
function displayPhone(phone) {
  const p = String(phone || "");
  const m = /^\+91(\d{5})(\d{5})$/.exec(p);
  return m ? `+91 ${m[1]} ${m[2]}` : p;
}

// "+91…" would be read as a formula by Excel; "91 98765 43210" stays plain text.
function csvPhone(phone) {
  const p = String(phone || "");
  const m = /^\+91(\d{5})(\d{5})$/.exec(p);
  if (m) return `91 ${m[1]} ${m[2]}`;
  return p.startsWith("+") ? `${p.slice(1)} (intl)` : p;
}

async function toCsv() {
  const docs = await (await col()).find({}).sort({ createdAt: -1 }).toArray();
  const head = [
    "Order", "Placed", "Payment status", "Fulfilment", "Amount (INR)", "Customer", "Phone", "Email",
    "Address line 1", "Address line 2", "City", "State", "PIN", "Items", "Customer note",
    "Admin note", "Payment ID", "Razorpay order", "Type",
  ];
  const rows = docs.map((o) => {
    const c = o.customer || {};
    const a = c.address || {};
    return [
      o.orderNumber || o.receipt || "",
      new Date(o.createdAt).toISOString(),
      STATUS_LABELS[o.status] || o.status,
      (FULFILLMENT.find((f) => f.id === o.fulfillment) || {}).label || "",
      (o.amount / 100).toFixed(2),
      c.name, csvPhone(c.phone), c.email, a.line1, a.line2, a.city, a.state, a.pincode,
      (o.items || []).map((i) => `${i.name} x${i.qty}`).join("; "),
      c.note, o.adminNote, o.paymentId, o.razorpayOrderId, o.kind === "test" ? "Test" : "Order",
    ].map(csvCell).join(",");
  });
  return "﻿" + [head.map(csvCell).join(","), ...rows].join("\r\n") + "\r\n";
}

module.exports = {
  FULFILLMENT,
  STATUS_LABELS,
  INDIAN_STATES,
  setDbReady,
  newOrderNumber,
  validateCustomer,
  normalizePhone,
  displayPhone,
  formatAddress,
  razorpayNotes,
  recordOrder,
  markPaid,
  markFailed,
  list,
  counts,
  findById,
  setFulfillment,
  forUser,
  toCsv,
};
