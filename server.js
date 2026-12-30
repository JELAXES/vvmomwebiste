require("dotenv").config({ quiet: true });

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const session = require("express-session");
const MongoStore = require("connect-mongo").default;
const multer = require("multer");

const db = require("./db");
const mongo = require("./mongo");
const messages = require("./messages");
const cart = require("./cart");
const payments = require("./payments");
const orders = require("./orders");
const media = require("./media");
const products = require("./products");
const {
  getProducts,
  getAllProducts,
  getProductBySlug,
  getAnyProductBySlug,
  getShopTypes,
  getTypeOptions,
  getColors,
  getCollections,
} = products;
const { attachLocals, requireAuth, requireAdmin, setFlash } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3000;

// Admin sign-in. Set ADMIN_EMAIL / ADMIN_PASSWORD in the environment for any real
// deployment; the defaults below are only meant for local development.
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "admin@admin.com").trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
const ADMIN_USING_DEFAULTS = !process.env.ADMIN_PASSWORD;

// Wrap async route handlers so rejected promises reach the error middleware
// instead of crashing the process.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Uploads are held in memory, then stored in MongoDB by media.js.
const IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic", ".heif"]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: media.MAX_BYTES, files: 30, fields: 400 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (String(file.mimetype || "").startsWith("image/") || IMG_EXT.has(ext)) cb(null, true);
    else cb(new media.UploadError(`"${file.originalname}" isn't an image file.`));
  },
});
const uploadFields = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "gallery", maxCount: 12 },
]);
const uploadMany = upload.array("images", 30);

// Session secret: prefer .env, otherwise persist one to disk so logins don't
// drop on every reload.
const SECRET_FILE = path.join(DATA_DIR, ".session-secret");
let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  if (fs.existsSync(SECRET_FILE)) {
    SESSION_SECRET = fs.readFileSync(SECRET_FILE, "utf-8").trim();
  } else {
    SESSION_SECRET = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SECRET_FILE, SESSION_SECRET, "utf-8");
  }
}

// Cache-busting token for CSS/JS, so long browser caching never serves stale assets.
const ASSET_VERSION = (() => {
  const h = crypto.createHash("sha1");
  for (const f of ["css/style.css", "js/main.js", "js/checkout.js", "js/admin.js"]) {
    try {
      h.update(fs.readFileSync(path.join(__dirname, "public", f)));
    } catch (e) {
      /* missing file: ignore */
    }
  }
  return h.digest("hex").slice(0, 10);
})();

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.set("trust proxy", 1);

app.use(express.urlencoded({ extended: true, parameterLimit: 20000 }));
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public"), { maxAge: "7d" }));

// Sessions are configured in start(): MongoDB-backed when the database is
// reachable, in-memory otherwise (so a dead DB can't crash the whole site).
let dbReady = false;
let sessionMiddleware = null;
function buildSession(useMongo) {
  return session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 * 14 },
    store: useMongo
      ? MongoStore.create({
          clientPromise: mongo.getClient(),
          dbName: mongo.DB_NAME,
          collectionName: "sessions",
          ttl: 60 * 60 * 24 * 14,
        })
      : undefined,
  });
}
app.use((req, res, next) => sessionMiddleware(req, res, next));
app.use(wrap(attachLocals));
app.use((req, res, next) => {
  res.locals.siteName = "Razzle Dazzle Studios";
  res.locals.currentPath = req.path;
  res.locals.cartCount = cart.cartCount(req.session);
  res.locals.assetVersion = ASSET_VERSION;
  res.locals.baseUrl = `${req.protocol}://${req.get("host")}`;
  res.locals.navTypes = getShopTypes().slice(0, 4);
  // Only the public key id reaches templates; the secret stays in payments.js.
  res.locals.paymentsEnabled = payments.isEnabled;
  res.locals.paymentsLive = payments.isLive;
  res.locals.razorpayKeyId = payments.KEY_ID;
  res.locals.inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
  res.locals.phone = orders.displayPhone;
  next();
});

// ---------- Uploaded media ----------

app.get(
  "/media/:id",
  wrap(async (req, res) => {
    if (!dbReady) return res.status(503).end();
    const img = await media.load(req.params.id);
    if (!img) return res.status(404).end();
    res.set({
      "Content-Type": img.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: `"${req.params.id}"`,
    });
    res.send(img.body);
  })
);

// ---------- Public site ----------

// Home page tiles, one per main type (same order as SHOP_TYPES in products.js).
// `cover` is the piece to show; if it's gone, the newest piece of that type is used.
const HOME_TILES = [
  { sub: "One strand or many.", cover: "jewel-071", tone: "light" },
  { sub: "A little something for the wrist.", tone: "dark" },
  { sub: "Small pieces. Big entrance.", cover: "jewel-053", tone: "dark" },
  { sub: "Made to be worn together.", cover: "jewel-046", tone: "light" },
];

app.get("/", (req, res) => {
  const all = getProducts();
  const fresh = all.filter((p) => p.isNew);
  const latest = (fresh.length ? fresh : all).slice(0, 20);

  const lineupSlugs = ["jewel-079", "jewel-071", "jewel-077", "jewel-081", "jewel-083"];
  let lineup = lineupSlugs.map((s) => all.find((p) => p.slug === s)).filter(Boolean);
  if (lineup.length < 5) lineup = [...lineup, ...latest.filter((p) => !lineup.includes(p))].slice(0, 5);

  const tiles = getShopTypes().slice(0, HOME_TILES.length).map((type, i) => {
    const { cover, ...look } = HOME_TILES[i];
    const pieces = all.filter((p) => p.category === type.name);
    return { ...look, name: type.name, p: pieces.find((p) => p.slug === cover) || pieces[0] || null };
  });

  const flagged = all.filter((p) => p.featured);
  const featured = [...flagged, ...all.filter((p) => !p.featured && !p.isNew)].slice(0, 8);
  res.render("index", { lineup, latest, tiles, featured, totalPieces: all.length });
});

app.get("/collection", (req, res) => {
  const { q, sort } = req.query;
  const category = String(req.query.category || "All");
  const onlyNew = req.query.new === "1";
  const types = getShopTypes();
  // Older links used stones (Emerald) or necklace styles (Chokers) as the category:
  // send those to a search for the same word instead of an empty page.
  if (category !== "All" && !types.some((t) => t.name === category)) {
    return res.redirect("/collection?q=" + encodeURIComponent(category));
  }
  let list = getProducts();
  if (category !== "All") list = list.filter((p) => p.category === category);
  if (onlyNew) list = list.filter((p) => p.isNew);
  if (q) {
    const needle = String(q).toLowerCase();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(needle) ||
        p.category.toLowerCase().includes(needle) ||
        String(p.style || "").toLowerCase().includes(needle) ||
        String(p.color || "").toLowerCase().includes(needle) ||
        String(p.description || "").toLowerCase().includes(needle)
    );
  }
  if (sort === "price-asc") list = [...list].sort((a, b) => a.price - b.price);
  if (sort === "price-desc") list = [...list].sort((a, b) => b.price - a.price);

  res.render("collection", {
    products: list,
    types,
    totalCount: getProducts().length,
    activeCategory: category,
    onlyNew,
    q: q || "",
    sort: sort || "",
  });
});

app.get("/product/:slug", (req, res) => {
  const product = getProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  const related = getProducts()
    .filter((p) => p.category === product.category && p.slug !== product.slug)
    .slice(0, 10);
  const inWishlist =
    res.locals.currentUser && (res.locals.currentUser.wishlist || []).includes(product.slug);
  res.render("product", { product, related, inWishlist });
});

app.post(
  "/wishlist/:slug/toggle",
  requireAuth,
  wrap(async (req, res) => {
    await db.toggleWishlist(req.session.userId, req.params.slug);
    res.redirect(req.get("referer") || "/collection");
  })
);

// ---------- Bag (cart) ----------

app.get("/cart", (req, res) => {
  res.render("cart", cart.cartDetailed(req.session));
});

app.post("/cart/add/:slug", (req, res) => {
  const product = getProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  cart.addItem(req.session, req.params.slug, req.body.qty);
  if (req.body.redirect === "checkout") return res.redirect("/checkout");
  if (req.body.redirect === "cart") return res.redirect("/cart");
  setFlash(req, "success", `${product.name} was added to your bag.`);
  res.redirect(req.get("referer") || "/collection");
});

app.post("/cart/update/:slug", (req, res) => {
  cart.setItem(req.session, req.params.slug, req.body.qty);
  res.redirect("/cart");
});

app.post("/cart/remove/:slug", (req, res) => {
  cart.removeItem(req.session, req.params.slug);
  res.redirect("/cart");
});

app.post("/cart/clear", (req, res) => {
  cart.clear(req.session);
  res.redirect("/cart");
});

// ---------- Checkout ----------

/** Flat form values from validated (or saved) customer details. */
function formValues(c) {
  if (!c) return {};
  const a = c.address || {};
  const phone = String(c.phone || "");
  return {
    name: c.name || "",
    email: c.email || "",
    phone: phone.startsWith("+91") ? phone.slice(3) : phone,
    line1: a.line1 || "",
    line2: a.line2 || "",
    city: a.city || "",
    state: a.state || "",
    pincode: a.pincode || "",
    note: c.note || "",
  };
}

app.get("/checkout", (req, res) => {
  const detail = cart.cartDetailed(req.session);
  if (!detail.items.length) return res.redirect("/cart");
  const user = res.locals.currentUser;
  let saved = req.session.checkoutDetails;
  if (!saved && user) {
    saved = { name: user.name, email: user.email, ...((user.contact && { phone: user.contact.phone, address: user.contact.address }) || {}) };
  }
  res.render("checkout", { ...detail, values: formValues(saved), states: orders.INDIAN_STATES });
});

// Shared by the checkout and the admin ₹1 test: create the Razorpay order, record
// it, and remember it on the session so /api/verify-payment can match it.
async function startCheckout(req, res, { amount, items, kind, customer }) {
  const orderNumber = orders.newOrderNumber();
  let order;
  try {
    order = await payments.createOrder({
      amount,
      currency: "INR",
      receipt: orderNumber,
      notes: { order: orderNumber, kind, ...orders.razorpayNotes(customer, items) },
    });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }

  const snapshot = {
    orderNumber,
    razorpayOrderId: order.id,
    amount: order.amount,
    currency: order.currency,
    items,
    kind,
    customer: customer || null,
    userId: req.session.userId || null,
  };
  await orders.recordOrder(snapshot);
  req.session.pendingOrder = { id: order.id, amount: order.amount, kind, snapshot };

  res.json({
    order_id: order.id,
    amount: order.amount,
    currency: order.currency,
    order_number: orderNumber,
    customer: customer ? { name: customer.name, email: customer.email, contact: customer.phone } : null,
  });
}

// Creates a Razorpay order for the current bag, after checking the customer's
// contact and delivery details. The amount is computed here from catalog prices.
app.post(
  "/api/create-order",
  wrap(async (req, res) => {
    const { items, subtotal } = cart.cartDetailed(req.session);
    if (!items.length) return res.status(400).json({ error: "Your bag is empty." });

    const { value: customer, errors } = orders.validateCustomer(req.body && req.body.customer);
    req.session.checkoutDetails = customer;
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: "Please check the highlighted details.", fields: errors });
    }

    const amount = Math.round(subtotal * 100); // rupees -> paise
    if (amount < payments.MIN_AMOUNT_PAISE) {
      return res.status(400).json({ error: "Order amount must be at least ₹1." });
    }

    if (req.session.userId && dbReady) {
      db.saveContact(req.session.userId, { phone: customer.phone, address: customer.address }).catch((err) =>
        console.error("Could not save contact details:", err.message)
      );
    }

    await startCheckout(req, res, {
      amount,
      kind: "cart",
      items: items.map((i) => ({
        slug: i.product.slug,
        name: i.product.name,
        price: i.product.price,
        qty: i.qty,
        image: i.product.image,
        category: i.product.category,
      })),
      customer,
    });
  })
);

// Admin-only ₹1 (100 paise) payment to check the gateway end to end.
app.post(
  "/api/admin/test-order",
  wrap(async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: "Admin sign-in required." });
    await startCheckout(req, res, { amount: payments.MIN_AMOUNT_PAISE, kind: "test", items: [], customer: null });
  })
);

// Verifies the checkout signature. Only a matching signature marks the order paid.
app.post(
  "/api/verify-payment",
  wrap(async (req, res) => {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, error: "Missing payment details." });
    }
    const pending = req.session.pendingOrder;
    if (!pending || pending.id !== razorpay_order_id) {
      return res.status(400).json({ success: false, error: "Unknown order for this session." });
    }
    const valid = payments.verifySignature({
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });
    if (!valid) {
      return res.status(400).json({ success: false, error: "Payment verification failed." });
    }

    await orders.markPaid(razorpay_order_id, razorpay_payment_id, pending.snapshot);
    req.session.pendingOrder = null;
    if (pending.kind === "test") {
      setFlash(req, "success", `₹1 test payment succeeded. Payment ID: ${razorpay_payment_id}`);
      return res.json({ success: true, payment_id: razorpay_payment_id, redirect: "/admin/orders" });
    }
    cart.clear(req.session);
    req.session.lastOrder = { ...pending.snapshot, paymentId: razorpay_payment_id, paidAt: new Date().toISOString() };
    res.json({ success: true, payment_id: razorpay_payment_id, redirect: "/order/confirmed" });
  })
);

// Best-effort record of a failed attempt (from the checkout's payment.failed event).
app.post(
  "/api/payment-failed",
  wrap(async (req, res) => {
    const { razorpay_order_id, reason } = req.body || {};
    const pending = req.session.pendingOrder;
    if (pending && pending.id === razorpay_order_id) {
      await orders.markFailed(razorpay_order_id, String(reason || "").slice(0, 300));
    }
    res.json({ ok: true });
  })
);

app.get("/order/confirmed", (req, res) => {
  const order = req.session.lastOrder;
  if (!order) return res.redirect("/");
  res.render("order-confirmed", { order, address: orders.formatAddress(order.customer) });
});

app.get("/about", (req, res) => {
  const all = getProducts();
  const pick = ["jewel-071", "jewel-079", "jewel-067", "jewel-077", "jewel-085", "jewel-081"]
    .map((s) => all.find((p) => p.slug === s))
    .filter(Boolean);
  res.render("about", { gallery: pick.length >= 3 ? pick : all.slice(0, 6) });
});

app.get("/contact", (req, res) => res.render("contact", { product: getProductBySlug(String(req.query.piece || "")) || null }));

app.post(
  "/contact",
  wrap(async (req, res) => {
    const { name, email, subject, message } = req.body;
    if (!name || !email || !message) {
      setFlash(req, "error", "Please fill in your name, email and message.");
      return res.redirect("/contact");
    }
    if (!dbReady) {
      setFlash(req, "error", "Sorry, messages can't be sent right now. Please try again in a little while.");
      return res.redirect("/contact");
    }
    await messages.addMessage({
      name: String(name).slice(0, 120),
      email: String(email).slice(0, 160),
      subject: String(subject || "").slice(0, 200),
      message: String(message).slice(0, 5000),
    });
    setFlash(req, "success", "Thank you. Your message has been sent.");
    res.redirect("/contact");
  })
);

// ---------- Customer accounts ----------

app.get("/register", (req, res) => {
  if (req.session.userId) return res.redirect("/account");
  res.render("register", { formError: null, values: {} });
});

app.post(
  "/register",
  wrap(async (req, res) => {
    const { name, email, password, confirmPassword } = req.body;
    if (!name || !email || !password || !confirmPassword) {
      return res.render("register", { formError: "All fields are required.", values: req.body });
    }
    if (password.length < 6) {
      return res.render("register", {
        formError: "Password must be at least 6 characters.",
        values: req.body,
      });
    }
    if (password !== confirmPassword) {
      return res.render("register", { formError: "Passwords do not match.", values: req.body });
    }
    try {
      const user = await db.createUser({ name: name.trim(), email: email.trim(), password });
      req.session.userId = user.id;
      setFlash(req, "success", `Welcome to Razzle Dazzle Studios, ${user.name}.`);
      res.redirect("/account");
    } catch (err) {
      res.render("register", { formError: err.message, values: req.body });
    }
  })
);

app.get("/login", (req, res) => {
  if (req.session.userId) return res.redirect("/account");
  res.render("login", { formError: null, values: {}, next: req.query.next || "" });
});

app.post(
  "/login",
  wrap(async (req, res) => {
    const { email, password, next } = req.body;
    const user = await db.findByEmail(email || "");
    if (!user || !db.verifyPassword(user, password || "")) {
      return res.render("login", {
        formError: "Incorrect email or password.",
        values: req.body,
        next: next || "",
      });
    }
    req.session.userId = user.id;
    setFlash(req, "success", `Welcome back, ${user.name}.`);
    const safeNext = typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/account";
    res.redirect(safeNext);
  })
);

app.post("/logout", (req, res) => {
  req.session.userId = null;
  req.session.checkoutDetails = null;
  res.redirect("/");
});

app.get(
  "/account",
  requireAuth,
  wrap(async (req, res) => {
    const user = await db.findById(req.session.userId);
    if (!user) {
      req.session.userId = null;
      return res.redirect("/login");
    }
    const wishlistProducts = getProducts().filter((p) => (user.wishlist || []).includes(p.slug));
    const myOrders = await orders.forUser(user.id);
    res.render("account", { user: db.toPublicUser(user), wishlistProducts, myOrders, fulfillment: orders.FULFILLMENT });
  })
);

// ---------- Admin ----------

app.get("/admin/login", (req, res) => {
  if (req.session.isAdmin) return res.redirect("/admin");
  res.render("admin/login", { formError: null });
});

app.post(
  "/admin/login",
  wrap(async (req, res) => {
    const { username, password } = req.body;
    const email = String(username || "").trim().toLowerCase();

    // The configured admin always works, even if MongoDB is down.
    const builtIn = email === ADMIN_EMAIL && password === ADMIN_PASSWORD;
    let user = null;
    if (!builtIn && dbReady) {
      try {
        user = await db.findByEmail(email);
      } catch (err) {
        console.error("Admin login lookup failed:", err.message);
      }
    }
    const ok = builtIn || (user && user.role === "admin" && db.verifyPassword(user, password || ""));
    if (!ok) {
      return res.render("admin/login", { formError: "Invalid admin credentials." });
    }
    req.session.regenerate((err) => {
      if (err) return res.render("admin/login", { formError: "Could not sign in. Please try again." });
      req.session.isAdmin = true;
      req.session.adminId = user ? user.id : "builtin-admin";
      res.redirect("/admin");
    });
  })
);

app.post("/admin/logout", (req, res) => {
  req.session.isAdmin = false;
  req.session.adminId = null;
  res.redirect("/admin/login");
});

// Counts shown on the admin tabs (orders to fulfil, unread messages).
async function adminBadges(req, res, next) {
  res.locals.badges = { orders: 0, messages: 0 };
  res.locals.dbReady = dbReady;
  if (dbReady) {
    try {
      const [c, msgs] = await Promise.all([orders.counts(), messages.readAll()]);
      res.locals.badges = { orders: c.open, messages: msgs.filter((m) => !m.read).length };
      res.locals.orderCounts = c;
      res.locals.allMessages = msgs;
    } catch (err) {
      console.error("Admin badge counts failed:", err.message);
    }
  }
  next();
}
const admin = [requireAdmin, wrap(adminBadges)];

function requireDb(req, res, next) {
  if (dbReady) return next();
  const msg = "Database is offline — changes can't be saved right now.";
  if (req.accepts(["html", "json"]) === "json") return res.status(503).json({ error: msg });
  setFlash(req, "error", msg);
  res.redirect(req.get("referer") || "/admin/products");
}

app.get(
  "/admin",
  admin,
  wrap(async (req, res) => {
    const safe = (fn) => (dbReady ? fn().catch((err) => (console.error(err.message), [])) : Promise.resolve([]));
    const [users, recentOrders] = await Promise.all([
      safe(() => db.allUsersPublic()),
      safe(() => orders.list({}, 6)),
    ]);
    users.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const allMessages = res.locals.allMessages || [];
    if (!dbReady && !res.locals.flash) {
      res.locals.flash = {
        type: "error",
        message: "Database is offline — check MONGODB_URI. Orders, customers, messages and catalog edits are unavailable.",
      };
    }
    const all = getAllProducts();
    const live = all.filter((p) => !p.hidden);
    res.render("admin/dashboard", {
      users,
      messages: allMessages,
      recentOrders,
      counts: res.locals.orderCounts || { all: 0, paid: 0, created: 0, failed: 0, test: 0, open: 0, revenuePaise: 0 },
      statusLabels: orders.STATUS_LABELS,
      stats: {
        live: live.length,
        hidden: all.length - live.length,
        placeholderPrices: live.filter((p) => p.pricePlaceholder).length,
        autoNamed: live.filter((p) => p.namePlaceholder).length,
        watermarked: all.filter((p) => p.hidden && p.hiddenReason).length,
        unreadMessages: allMessages.filter((m) => !m.read).length,
      },
      adminUsingDefaults: ADMIN_USING_DEFAULTS,
    });
  })
);

// ----- Admin: orders -----

app.get(
  "/admin/orders",
  admin,
  wrap(async (req, res) => {
    const status = String(req.query.status || "");
    const q = String(req.query.q || "");
    const list = dbReady ? await orders.list({ status, q }) : [];
    res.render("admin/orders", {
      orders: list,
      status,
      q,
      counts: res.locals.orderCounts || { all: 0, paid: 0, created: 0, failed: 0, test: 0, open: 0, revenuePaise: 0 },
      statusLabels: orders.STATUS_LABELS,
      fulfillment: orders.FULFILLMENT,
      formatAddress: orders.formatAddress,
    });
  })
);

app.get(
  "/admin/orders.csv",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const stamp = new Date().toISOString().slice(0, 10);
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="razzle-dazzle-orders-${stamp}.csv"`,
    });
    res.send(await orders.toCsv());
  })
);

app.post(
  "/admin/orders/:id/fulfillment",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const ok = await orders.setFulfillment(req.params.id, {
      fulfillment: req.body.fulfillment,
      adminNote: req.body.adminNote,
    });
    setFlash(req, ok ? "success" : "error", ok ? "Order updated." : "Order not found.");
    res.redirect(req.get("referer") || "/admin/orders");
  })
);

app.post(
  "/admin/orders/:id/sync",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const order = await orders.findById(req.params.id);
    const back = req.get("referer") || "/admin/orders";
    if (!order) {
      setFlash(req, "error", "Order not found.");
      return res.redirect(back);
    }
    try {
      const r = await payments.lookupOrder(order.razorpayOrderId);
      if (r.state === "paid") {
        await orders.markPaid(order.razorpayOrderId, r.paymentId, order);
        setFlash(req, "success", `Razorpay confirms ${order.orderNumber || "this order"} was paid (${r.paymentId}). Marked as paid.`);
      } else if (r.state === "failed") {
        await orders.markFailed(order.razorpayOrderId, r.reason);
        setFlash(req, "error", `Razorpay says the payment failed: ${r.reason}`);
      } else {
        setFlash(req, "error", `Not paid yet. ${r.reason}`);
      }
    } catch (err) {
      console.error("Razorpay lookup failed:", err.message || err);
      setFlash(req, "error", "Couldn't reach Razorpay to check this order. Try again in a minute.");
    }
    res.redirect(back);
  })
);

// ----- Admin: catalog -----

const STATE_FILTERS = {
  live: (p) => !p.hidden,
  hidden: (p) => p.hidden,
  placeholder: (p) => p.pricePlaceholder || p.namePlaceholder,
  new: (p) => p.isNew,
};

app.get("/admin/products", admin, (req, res) => {
  const q = String(req.query.q || "").toLowerCase().trim();
  const category = req.query.category || "All";
  const state = STATE_FILTERS[req.query.state] ? req.query.state : "all";
  let list = getAllProducts();
  if (category !== "All") list = list.filter((p) => p.category === category);
  if (state !== "all") list = list.filter(STATE_FILTERS[state]);
  if (q) {
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        String(p.color || "").toLowerCase().includes(q) ||
        p.slug.includes(q)
    );
  }
  const all = getAllProducts();
  res.render("admin/products", {
    products: list,
    allCount: all.length,
    stateCounts: Object.fromEntries(Object.entries(STATE_FILTERS).map(([k, fn]) => [k, all.filter(fn).length])),
    categories: getTypeOptions(),
    colors: getColors(),
    activeCategory: category,
    state,
    q: req.query.q || "",
  });
});

// Picks the type from the <select>, or the free-text box when "+ New type" is chosen.
function typeFromBody(body) {
  return body.category === "__new__" ? body.newCategory : body.category;
}

function asList(v) {
  if (v === undefined || v === null || v === "") return [];
  return (Array.isArray(v) ? v : [v]).filter(Boolean).map(String);
}

app.post(
  "/admin/products/bulk-update",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const changed = await products.bulkUpdate(req.body.rows || {});
    setFlash(req, "success", changed ? `Saved changes to ${changed} piece${changed === 1 ? "" : "s"}.` : "Nothing to save — no changes.");
    res.redirect(req.get("referer") || "/admin/products");
  })
);

app.post(
  "/admin/products/bulk-visibility",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const slugs = asList(req.body.slugs);
    const hidden = req.body.hidden === "1";
    if (!slugs.length) {
      setFlash(req, "error", "Tick at least one piece first.");
      return res.redirect(req.get("referer") || "/admin/products");
    }
    const n = await products.setHidden(slugs, hidden);
    setFlash(req, "success", `${n} piece${n === 1 ? "" : "s"} ${hidden ? "hidden from" : "shown in"} the shop.`);
    res.redirect(req.get("referer") || "/admin/products");
  })
);

// "Add pieces": several photos at once, each with its own name / type / price.
app.get("/admin/products/bulk", admin, (req, res) => {
  res.render("admin/bulk-add", { categories: getTypeOptions(), colors: getColors() });
});

app.post(
  "/admin/products/bulk",
  requireAdmin,
  requireDb,
  uploadMany,
  wrap(async (req, res) => {
    const files = req.files || [];
    const rows = Array.isArray(req.body.rows) ? req.body.rows : Object.values(req.body.rows || {});
    if (!files.length) return res.status(400).json({ error: "Add at least one photo." });
    if (rows.length !== files.length) return res.status(400).json({ error: "Each photo needs its details. Please try again." });

    const errors = {};
    const clean = rows.map((r, i) => {
      const row = {
        name: String((r && r.name) || "").trim().slice(0, 120),
        category: String((r && r.category) || "").trim().slice(0, 60) || "Necklaces",
        color: String((r && r.color) || "").trim().slice(0, 60),
        price: products.toPrice(r && r.price, 0),
        description: String((r && r.description) || "").trim().slice(0, 1500),
        featured: r && (r.featured === "on" || r.featured === "true"),
      };
      const e = {};
      if (!row.name) e.name = "Add a name.";
      if (!row.price) e.price = "Add a price.";
      if (Object.keys(e).length) errors[i] = e;
      return row;
    });
    if (Object.keys(errors).length) return res.status(400).json({ error: "Some pieces are missing details.", rows: errors });
    files.forEach(media.assertImage); // check every photo before saving any

    const urls = await media.saveUploads(files);
    const slugs = await products.createProducts(clean.map((row, i) => ({ ...row, image: urls[i] })));
    setFlash(req, "success", `${slugs.length} new piece${slugs.length === 1 ? " is" : "s are"} now live in the shop.`);
    res.json({ ok: true, created: slugs, redirect: "/admin/products?state=new" });
  })
);

app.get("/admin/products/new", admin, (req, res) => {
  res.render("admin/product-edit", { product: null, categories: getTypeOptions(), colors: getColors() });
});

app.post(
  "/admin/products/new",
  requireAdmin,
  requireDb,
  uploadFields,
  wrap(async (req, res) => {
    const mainFile = req.files && req.files.image && req.files.image[0];
    [mainFile, ...((req.files && req.files.gallery) || [])].filter(Boolean).forEach(media.assertImage);
    const image = mainFile ? await media.saveUpload(mainFile) : String(req.body.imageUrl || "").trim();
    if (!req.body.name || !req.body.name.trim() || !image) {
      setFlash(req, "error", "A new piece needs at least a name and a photo.");
      return res.redirect("/admin/products/new");
    }
    const gallery = await media.saveUploads((req.files && req.files.gallery) || []);
    if (req.body.galleryUrl && req.body.galleryUrl.trim()) gallery.push(req.body.galleryUrl.trim());
    const slug = await products.createProduct({
      name: req.body.name,
      category: typeFromBody(req.body),
      color: req.body.color,
      price: req.body.price,
      description: req.body.description,
      featured: req.body.featured === "on",
      image,
      gallery,
    });
    setFlash(req, "success", "New piece added to the shop.");
    res.redirect("/admin/products/" + slug + "/edit");
  })
);

app.get("/admin/products/:slug/edit", admin, (req, res) => {
  const product = getAnyProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  res.render("admin/product-edit", { product, categories: getTypeOptions(), colors: getColors() });
});

app.post(
  "/admin/products/:slug",
  requireAdmin,
  requireDb,
  uploadFields,
  wrap(async (req, res) => {
    const slug = req.params.slug;
    const product = getAnyProductBySlug(slug);
    if (!product) return res.status(404).render("404");

    const fields = {
      name: req.body.name,
      category: typeFromBody(req.body),
      color: req.body.color,
      price: req.body.price,
      description: req.body.description,
      featured: req.body.featured === "on",
      isNew: req.body.isNew === "on",
      hidden: req.body.visible !== "on",
    };
    const mainFile = req.files && req.files.image && req.files.image[0];
    [mainFile, ...((req.files && req.files.gallery) || [])].filter(Boolean).forEach(media.assertImage);
    if (mainFile) fields.image = await media.saveUpload(mainFile);
    else if (req.body.imageUrl && req.body.imageUrl.trim()) fields.image = req.body.imageUrl.trim();
    await products.updateProduct(slug, fields);

    const galleryUrls = await media.saveUploads((req.files && req.files.gallery) || []);
    if (req.body.galleryUrl && req.body.galleryUrl.trim()) galleryUrls.push(req.body.galleryUrl.trim());
    await products.addGalleryImages(slug, galleryUrls);

    if (fields.image && fields.image !== product.image) {
      await media.removeUnreferenced([product.image], products.referencedImages());
    }
    setFlash(req, "success", "Saved.");
    res.redirect("/admin/products/" + slug + "/edit");
  })
);

app.post(
  "/admin/products/:slug/visibility",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const hidden = req.body.hidden === "1";
    await products.updateProduct(req.params.slug, { hidden });
    setFlash(req, "success", hidden ? "Piece hidden from the shop." : "Piece is back in the shop.");
    res.redirect(req.get("referer") || "/admin/products");
  })
);

app.post(
  "/admin/products/:slug/delete",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const product = getAnyProductBySlug(req.params.slug);
    if (!product || !product.custom) {
      setFlash(req, "error", "Only pieces added from the admin panel can be deleted — hide this one instead.");
      return res.redirect(req.get("referer") || "/admin/products");
    }
    await products.deleteProduct(req.params.slug);
    await media.removeUnreferenced([product.image, ...(product.gallery || [])], products.referencedImages());
    setFlash(req, "success", `"${product.name}" was deleted.`);
    res.redirect("/admin/products");
  })
);

app.post(
  "/admin/products/:slug/gallery/remove",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    await products.removeGalleryImage(req.params.slug, req.body.url);
    await media.removeUnreferenced([req.body.url], products.referencedImages());
    setFlash(req, "success", "Photo removed.");
    res.redirect("/admin/products/" + req.params.slug + "/edit");
  })
);

app.post(
  "/admin/products/:slug/reset",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const before = getAnyProductBySlug(req.params.slug);
    await products.resetProduct(req.params.slug);
    if (before) await media.removeUnreferenced([before.image, ...(before.gallery || [])], products.referencedImages());
    setFlash(req, "success", "Piece reset to its original details.");
    res.redirect("/admin/products/" + req.params.slug + "/edit");
  })
);

// ----- Admin: types (rename + bulk move) -----

app.get("/admin/collections", admin, (req, res) => {
  res.render("admin/collections", {
    collections: getCollections(),
    products: getAllProducts(),
    categories: getTypeOptions(),
  });
});

app.post(
  "/admin/collections/rename",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    await products.renameCategory(req.body.from, req.body.to);
    setFlash(req, "success", `Type "${req.body.from}" renamed to "${req.body.to}".`);
    res.redirect("/admin/collections");
  })
);

app.post(
  "/admin/collections/move",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const slugs = asList(req.body.slugs);
    const target = (req.body.target === "__new__" ? req.body.newCategory : req.body.target) || "";
    if (!slugs.length || !target.trim()) {
      setFlash(req, "error", "Select at least one piece and a type to move them to.");
      return res.redirect(req.get("referer") || "/admin/collections");
    }
    await products.moveProductsToCategory(slugs, target);
    setFlash(req, "success", `${slugs.length} piece(s) moved to "${target.trim()}".`);
    res.redirect(req.get("referer") || "/admin/collections");
  })
);

// ----- Admin: contact messages -----

app.get("/admin/messages", admin, (req, res) => {
  const allMessages = res.locals.allMessages || [];
  res.render("admin/messages", {
    messages: allMessages,
    unreadCount: allMessages.filter((m) => !m.read).length,
  });
});

app.post(
  "/admin/messages/:id/read",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    await messages.markRead(req.params.id);
    res.redirect(req.get("referer") || "/admin");
  })
);

app.post(
  "/admin/messages/:id/delete",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    await messages.remove(req.params.id);
    setFlash(req, "success", "Message deleted.");
    res.redirect(req.get("referer") || "/admin/messages");
  })
);

// ---------- Errors (e.g. bad upload) ----------
app.use((err, req, res, next) => {
  const isUpload = err instanceof media.UploadError || err instanceof multer.MulterError;
  if (!isUpload) console.error(err);
  let msg = "Something went wrong. Please try again.";
  if (err && err.code === "LIMIT_FILE_SIZE") msg = "That photo is too large (max 8 MB).";
  else if (err && err.code === "LIMIT_FILE_COUNT") msg = "That's a lot of photos — please add up to 30 at a time.";
  else if (isUpload) msg = err.message;

  const wantsJson = req.path.startsWith("/api/") || req.path === "/admin/products/bulk";
  if (wantsJson) return res.status(isUpload ? 400 : 500).json({ error: msg });
  if (req.path.startsWith("/admin")) {
    setFlash(req, "error", msg);
    return res.redirect(req.get("referer") || "/admin");
  }
  res.status(500).render("404", (renderErr, html) => res.send(renderErr ? "Something went wrong. Please try again." : html));
});

// ---------- 404 ----------
app.use((req, res) => res.status(404).render("404"));

async function start() {
  if (mongo.isEnabled) {
    const r = await mongo.ping();
    if (r.ok) {
      dbReady = true;
      console.log(`MongoDB connected (db: ${r.db})`);
      try {
        await db.ensureIndexes();
        await db.ensureAdmin({ username: ADMIN_EMAIL, password: ADMIN_PASSWORD, syncPassword: !ADMIN_USING_DEFAULTS });
        if (process.env.ADMIN_EMAIL) await db.demoteOtherAdmins(ADMIN_EMAIL);
      } catch (err) {
        console.error("MongoDB setup failed:", err.message);
      }
    } else {
      console.error(`MongoDB not connected: ${r.error}`);
      console.error("Running without a database (in-memory sessions). Fix MONGODB_URI in .env.");
    }
  } else {
    console.warn("MONGODB_URI not set — running without a database.");
  }
  sessionMiddleware = buildSession(dbReady);
  orders.setDbReady(dbReady);
  if (ADMIN_USING_DEFAULTS) {
    console.warn("⚠ Admin is using the default password. Set ADMIN_EMAIL and ADMIN_PASSWORD in the environment.");
  }

  if (dbReady) await products.init();

  app.listen(PORT, () => {
    console.log(`Razzle Dazzle Studios running at http://localhost:${PORT}`);
  });
}

start();
