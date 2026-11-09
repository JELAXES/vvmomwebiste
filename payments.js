const crypto = require("crypto");
const Razorpay = require("razorpay");
const mongo = require("./mongo");

// Razorpay Standard Checkout. Orders are created server-side from the session
// cart (the browser never decides the amount) and recorded in the `orders`
// collection. KEY_SECRET is only ever read here — never sent to the client.

const KEY_ID = process.env.RAZORPAY_KEY_ID || "";
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "";
const MIN_AMOUNT_PAISE = 100;

const isEnabled = Boolean(KEY_ID && KEY_SECRET);
const client = isEnabled ? new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET }) : null;

async function orders() {
  return (await mongo.getDb()).collection("orders");
}

/**
 * Create a Razorpay order. Throws an Error with `.status` set for the route to use:
 * 400 (bad amount), 401 (Razorpay rejected our keys), 500 (anything else).
 */
async function createOrder({ amount, currency = "INR", receipt, notes }) {
  if (!client) {
    throw Object.assign(new Error("Online payment is not configured."), { status: 500 });
  }
  if (!Number.isInteger(amount) || amount < MIN_AMOUNT_PAISE) {
    throw Object.assign(new Error("Order amount must be at least ₹1."), { status: 400 });
  }
  try {
    return await client.orders.create({ amount, currency, receipt, notes });
  } catch (err) {
    const status = err && err.statusCode === 401 ? 401 : 500;
    const detail = (err && err.error && err.error.description) || (err && err.message) || "unknown";
    console.error("Razorpay order creation failed:", detail);
    throw Object.assign(
      new Error(status === 401 ? "Payment gateway authentication failed." : "Could not start payment."),
      { status }
    );
  }
}

/** HMAC-SHA256(order_id + "|" + payment_id, KEY_SECRET), compared in constant time. */
function verifySignature({ orderId, paymentId, signature }) {
  if (!KEY_SECRET || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac("sha256", KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "utf-8");
  const b = Buffer.from(String(signature), "utf-8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ----- Order records -----
// Best-effort: a database outage must never block a customer's payment
// (Razorpay's dashboard remains the source of truth).

let dbReady = mongo.isEnabled;
function setDbReady(ready) {
  dbReady = Boolean(ready);
}

async function bestEffort(label, fn) {
  if (!dbReady) return;
  try {
    await fn(await orders());
  } catch (err) {
    console.error(`Order ${label} not recorded:`, err.message);
  }
}

function recordOrder(doc) {
  return bestEffort("create", (col) =>
    col.insertOne({ ...doc, status: "created", createdAt: new Date().toISOString() })
  );
}

function markPaid(razorpayOrderId, paymentId) {
  return bestEffort("paid", (col) =>
    col.updateOne(
      { razorpayOrderId },
      { $set: { status: "paid", paymentId, paidAt: new Date().toISOString() } }
    )
  );
}

function markFailed(razorpayOrderId, reason) {
  return bestEffort("failed", (col) =>
    col.updateOne(
      { razorpayOrderId, status: "created" },
      { $set: { status: "failed", failureReason: reason || "", updatedAt: new Date().toISOString() } }
    )
  );
}

module.exports = {
  KEY_ID,
  isEnabled,
  MIN_AMOUNT_PAISE,
  setDbReady,
  createOrder,
  verifySignature,
  recordOrder,
  markPaid,
  markFailed,
};
