const { getProductBySlug } = require("./products");

// Cart lives on the session as a plain { slug: qty } map so it survives
// navigation without needing an account.

function getCart(session) {
  return session && session.cart && typeof session.cart === "object" ? session.cart : {};
}

function cartCount(session) {
  return Object.values(getCart(session)).reduce((n, q) => n + (Number(q) || 0), 0);
}

function cartDetailed(session) {
  const cart = getCart(session);
  const items = [];
  let subtotal = 0;
  for (const [slug, qty] of Object.entries(cart)) {
    const product = getProductBySlug(slug);
    if (!product) continue;
    const q = Math.max(1, Number(qty) || 1);
    const lineTotal = product.price * q;
    subtotal += lineTotal;
    items.push({ product, qty: q, lineTotal });
  }
  return { items, subtotal, count: items.reduce((n, i) => n + i.qty, 0) };
}

function addItem(session, slug, qty) {
  if (!getProductBySlug(slug)) return;
  const cart = getCart(session);
  const add = Math.max(1, Number(qty) || 1);
  cart[slug] = Math.min(99, (Number(cart[slug]) || 0) + add);
  session.cart = cart;
}

function setItem(session, slug, qty) {
  const cart = getCart(session);
  const q = Number(qty) || 0;
  if (q <= 0) delete cart[slug];
  else cart[slug] = Math.min(99, q);
  session.cart = cart;
}

function removeItem(session, slug) {
  const cart = getCart(session);
  delete cart[slug];
  session.cart = cart;
}

function clear(session) {
  session.cart = {};
}

module.exports = { getCart, cartCount, cartDetailed, addItem, setItem, removeItem, clear };
