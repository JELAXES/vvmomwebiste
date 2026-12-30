const crypto = require("crypto");
const Razorpay = require("razorpay");

// Razorpay Standard Checkout. Orders are created server-side from the session
// cart (the browser never decides the amount). KEY_SECRET is only ever read
// here, never sent to the client. Order records live in orders.js.

const KEY_ID = process.env.RAZORPAY_KEY_ID || "";
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "";
const MIN_AMOUNT_PAISE = 100;

const isEnabled = Boolean(KEY_ID && KEY_SECRET);
const isLive = KEY_ID.startsWith("rzp_live_");
const client = isEnabled ? new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET }) : null;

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

/**
 * Ask Razorpay what happened to an order (for checkouts where the customer paid
 * but closed the window before we heard back). Returns
 * { state: "paid" | "failed" | "pending", paymentId?, reason? }.
 */
async function lookupOrder(razorpayOrderId) {
  if (!client) throw new Error("Online payment is not configured.");
  const res = await client.orders.fetchPayments(razorpayOrderId);
  const items = (res && res.items) || [];
  const captured = items.find((p) => p.status === "captured");
  if (captured) return { state: "paid", paymentId: captured.id, method: captured.method };
  const authorized = items.find((p) => p.status === "authorized");
  if (authorized) {
    return { state: "pending", paymentId: authorized.id, reason: "Payment authorised but not captured yet — capture it in the Razorpay dashboard." };
  }
  if (items.length && items.every((p) => p.status === "failed")) {
    const last = items[0];
    return { state: "failed", reason: last.error_description || "Payment failed" };
  }
  return { state: "pending", reason: items.length ? "Payment still in progress." : "No payment was attempted." };
}

module.exports = {
  KEY_ID,
  isEnabled,
  isLive,
  MIN_AMOUNT_PAISE,
  createOrder,
  verifySignature,
  lookupOrder,
};
