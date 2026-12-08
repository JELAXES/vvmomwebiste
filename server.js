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
const products = require("./products");
const {
  getProducts,
  getAllProducts,
  getProductBySlug,
  getAnyProductBySlug,
  getCategories,
  getTypeOptions,
  getColors,
  getCollections,
  updateProduct,
  createProduct,
  deleteProduct,
  addGalleryImages,
  removeGalleryImage,
  resetProduct,
  renameCategory,
  moveProductsToCategory,
} = products;
const { attachLocals, requireAuth, requireAdmin, setFlash } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_USERNAME = "admin@admin.com";
const ADMIN_PASSWORD = "admin123";

// Wrap async route handlers so rejected promises reach the error middleware
// instead of crashing the process.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Uploaded product imagery lands in public/uploads so the static middleware serves it.
const UPLOAD_DIR = path.join(__dirname, "public", "uploads");
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_IMG = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname) || ".jpg").toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 6 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_IMG.has(ext) && file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files (jpg, png, webp, gif, avif) are allowed."));
  },
});
const uploadFields = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "gallery", maxCount: 10 },
]);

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

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
// Sessions are configured in start(): MongoDB-backed when the database is
// reachable, in-memory otherwise (so a dead DB can't crash the whole site).
let dbReady = false;
let sessionMiddleware = null;
function buildSession(useMongo) {
  return session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 24 * 14 },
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
  // Only the public key id reaches templates; the secret stays in payments.js.
  res.locals.paymentsEnabled = payments.isEnabled;
  res.locals.razorpayKeyId = payments.KEY_ID;
  next();
});

// ---------- Public site ----------

app.get("/", (req, res) => {
  const products = getProducts();
  const hero = products.filter((p) => p.hero);
  // Pieces the admin flagged as featured first, topped up with the newest arrivals.
  const flagged = products.filter((p) => p.featured);
  const featured = [...flagged, ...products.filter((p) => !p.featured)].slice(0, 8);
  const types = getCollections()
    .filter((c) => products.some((p) => p.category === c.name))
    .map((c) => ({ ...c, image: (products.find((p) => p.category === c.name) || {}).image }));
  res.render("index", { hero, featured, products, types });
});

app.get("/collection", (req, res) => {
  const { category, q, sort } = req.query;
  let products = getProducts();
  if (category && category !== "All") {
    products = products.filter((p) => p.category === category);
  }
  if (q) {
    const needle = q.toLowerCase();
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(needle) ||
        p.category.toLowerCase().includes(needle) ||
        String(p.color || "").toLowerCase().includes(needle)
    );
  }
  if (sort === "price-asc") products = [...products].sort((a, b) => a.price - b.price);
  if (sort === "price-desc") products = [...products].sort((a, b) => b.price - a.price);

  res.render("collection", {
    products,
    categories: ["All", ...getCategories()],
    activeCategory: category || "All",
    q: q || "",
    sort: sort || "",
  });
});

app.get("/product/:slug", (req, res) => {
  const product = getProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  const related = getProducts()
    .filter((p) => p.category === product.category && p.slug !== product.slug)
    .slice(0, 4);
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

// ---------- Cart ----------

app.get("/cart", (req, res) => {
  res.render("cart", cart.cartDetailed(req.session));
});

app.post("/cart/add/:slug", (req, res) => {
  const product = getProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  cart.addItem(req.session, req.params.slug, req.body.qty);
  if (req.body.redirect === "cart") return res.redirect("/cart");
  setFlash(req, "success", `"${product.name}" added to your cart.`);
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

// ---------- Payments (Razorpay Standard Checkout) ----------

// Shared by the cart checkout and the admin ₹1 test: create the Razorpay order,
// record it, and remember it on the session so /api/verify-payment can match it.
async function startCheckout(req, res, { amount, items, notes, kind, customer }) {
  let order;
  try {
    order = await payments.createOrder({
      amount,
      currency: "INR",
      receipt: `rds_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      notes,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }

  await payments.recordOrder({
    razorpayOrderId: order.id,
    receipt: order.receipt,
    amount: order.amount,
    currency: order.currency,
    items,
    kind,
    userId: req.session.userId || null,
  });
  req.session.pendingOrder = { id: order.id, amount: order.amount, kind };

  res.json({ order_id: order.id, amount: order.amount, currency: order.currency, customer });
}

// Creates a Razorpay order for the current cart. The amount is computed here
// from catalog prices — any amount sent by the browser is ignored.
app.post(
  "/api/create-order",
  wrap(async (req, res) => {
    const { items, subtotal } = cart.cartDetailed(req.session);
    if (!items.length) return res.status(400).json({ error: "Your cart is empty." });

    const amount = Math.round(subtotal * 100); // rupees -> paise
    if (amount < payments.MIN_AMOUNT_PAISE) {
      return res.status(400).json({ error: "Order amount must be at least ₹1." });
    }

    const user = res.locals.currentUser;
    await startCheckout(req, res, {
      amount,
      kind: "cart",
      items: items.map((i) => ({
        slug: i.product.slug,
        name: i.product.name,
        price: i.product.price,
        qty: i.qty,
      })),
      notes: { items: items.map((i) => `${i.product.slug} x${i.qty}`).join(", ").slice(0, 250) },
      customer: user ? { name: user.name, email: user.email } : null,
    });
  })
);

// Admin-only ₹1 (100 paise) payment to check the gateway end to end.
app.post(
  "/api/admin/test-order",
  wrap(async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: "Admin sign-in required." });
    await startCheckout(req, res, {
      amount: payments.MIN_AMOUNT_PAISE,
      kind: "test",
      items: [],
      notes: { purpose: "Admin ₹1 test payment" },
      customer: null,
    });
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

    await payments.markPaid(razorpay_order_id, razorpay_payment_id);
    req.session.pendingOrder = null;
    if (pending.kind === "test") {
      setFlash(req, "success", `₹1 test payment succeeded. Payment ID: ${razorpay_payment_id}`);
    } else {
      cart.clear(req.session);
      setFlash(req, "success", `Payment received — thank you! Payment ID: ${razorpay_payment_id}`);
    }
    res.json({ success: true, payment_id: razorpay_payment_id });
  })
);

// Best-effort record of a failed attempt (from the checkout's payment.failed event).
app.post(
  "/api/payment-failed",
  wrap(async (req, res) => {
    const { razorpay_order_id, reason } = req.body || {};
    const pending = req.session.pendingOrder;
    if (pending && pending.id === razorpay_order_id) {
      await payments.markFailed(razorpay_order_id, String(reason || "").slice(0, 300));
    }
    res.json({ ok: true });
  })
);

app.get("/about", (req, res) => res.render("about"));

app.get("/contact", (req, res) => res.render("contact"));

app.post(
  "/contact",
  wrap(async (req, res) => {
    const { name, email, subject, message } = req.body;
    if (!name || !email || !message) {
      setFlash(req, "error", "Please fill in your name, email, and message.");
      return res.redirect("/contact");
    }
    await messages.addMessage({ name, email, subject, message });
    setFlash(req, "success", "Thank you — your message has been sent. We'll be in touch soon.");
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
      setFlash(req, "success", `Welcome to Razzle Dazzle Studios, ${user.name}!`);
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
    res.redirect(next && next.startsWith("/") ? next : "/account");
  })
);

app.post("/logout", (req, res) => {
  req.session.userId = null;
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
    res.render("account", { user: db.toPublicUser(user), wishlistProducts });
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

    // The built-in admin always works, even if MongoDB is down.
    const builtIn = email === ADMIN_USERNAME && password === ADMIN_PASSWORD;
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
    req.session.isAdmin = true;
    req.session.adminId = user ? user.id : "builtin-admin";
    res.redirect("/admin");
  })
);

app.post("/admin/logout", (req, res) => {
  req.session.isAdmin = false;
  req.session.adminId = null;
  res.redirect("/admin/login");
});

app.get(
  "/admin",
  requireAdmin,
  wrap(async (req, res) => {
    // Fall back to empty lists if MongoDB is unavailable, so the dashboard still loads.
    const safe = (p) => (dbReady ? p().catch((err) => (console.error(err.message), [])) : Promise.resolve([]));
    const users = (await safe(() => db.allUsersPublic())).sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    const allMessages = await safe(() => messages.readAll());
    if (!dbReady && !res.locals.flash) {
      res.locals.flash = {
        type: "error",
        message: "Database is offline — check MONGODB_URI in .env. Customers, messages and catalog edits are unavailable.",
      };
    }
    const products = getAllProducts();
    const collections = getCollections();
    res.render("admin/dashboard", {
      users,
      messages: allMessages,
      products,
      collections,
      stats: {
        totalUsers: users.length,
        totalProducts: products.length,
        totalCollections: collections.length,
        catalogValue: products.reduce((sum, p) => sum + p.price, 0),
        totalMessages: allMessages.length,
        unreadMessages: allMessages.filter((m) => !m.read).length,
      },
    });
  })
);

// ----- Admin: full catalog overview -----

app.get("/admin/products", requireAdmin, (req, res) => {
  const q = (req.query.q || "").toLowerCase().trim();
  const category = req.query.category || "All";
  let products = getAllProducts();
  if (category !== "All") products = products.filter((p) => p.category === category);
  if (q) {
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        String(p.color || "").toLowerCase().includes(q) ||
        p.slug.includes(q)
    );
  }
  res.render("admin/products", {
    products,
    allCount: getAllProducts().length,
    categories: getTypeOptions(),
    activeCategory: category,
    q: req.query.q || "",
  });
});

// Picks the type from the <select>, or the free-text box when "+ New type" is chosen.
function typeFromBody(body) {
  return body.category === "__new__" ? body.newCategory : body.category;
}

function requireDb(req, res, next) {
  if (dbReady) return next();
  setFlash(req, "error", "Database is offline — catalog changes can't be saved right now.");
  res.redirect(req.get("referer") || "/admin/products");
}

app.get("/admin/products/new", requireAdmin, (req, res) => {
  res.render("admin/product-edit", {
    product: null,
    categories: getTypeOptions(),
    colors: getColors(),
  });
});

app.post(
  "/admin/products/new",
  requireAdmin,
  requireDb,
  uploadFields,
  wrap(async (req, res) => {
    const mainFile = req.files && req.files.image && req.files.image[0];
    const image = mainFile
      ? "/uploads/" + mainFile.filename
      : (req.body.imageUrl || "").trim();
    if (!req.body.name || !req.body.name.trim() || !image) {
      setFlash(req, "error", "A new piece needs at least a name and a main image.");
      return res.redirect("/admin/products/new");
    }
    const gallery = ((req.files && req.files.gallery) || []).map((f) => "/uploads/" + f.filename);
    if (req.body.galleryUrl && req.body.galleryUrl.trim()) gallery.push(req.body.galleryUrl.trim());
    const slug = await createProduct({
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

app.get("/admin/products/:slug/edit", requireAdmin, (req, res) => {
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
    if (mainFile) fields.image = "/uploads/" + mainFile.filename;
    else if (req.body.imageUrl && req.body.imageUrl.trim()) fields.image = req.body.imageUrl.trim();
    await updateProduct(slug, fields);

    const galleryFiles = (req.files && req.files.gallery) || [];
    const galleryUrls = galleryFiles.map((f) => "/uploads/" + f.filename);
    if (req.body.galleryUrl && req.body.galleryUrl.trim()) galleryUrls.push(req.body.galleryUrl.trim());
    await addGalleryImages(slug, galleryUrls);

    setFlash(req, "success", "Product saved.");
    res.redirect("/admin/products/" + slug + "/edit");
  })
);

app.post(
  "/admin/products/:slug/visibility",
  requireAdmin,
  requireDb,
  wrap(async (req, res) => {
    const hidden = req.body.hidden === "1";
    await updateProduct(req.params.slug, { hidden });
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
    await deleteProduct(req.params.slug);
    setFlash(req, "success", `"${product.name}" was deleted.`);
    res.redirect("/admin/products");
  })
);

app.post(
  "/admin/products/:slug/gallery/remove",
  requireAdmin,
  wrap(async (req, res) => {
    await removeGalleryImage(req.params.slug, req.body.url);
    setFlash(req, "success", "Image removed from gallery.");
    res.redirect("/admin/products/" + req.params.slug + "/edit");
  })
);

app.post(
  "/admin/products/:slug/reset",
  requireAdmin,
  wrap(async (req, res) => {
    await resetProduct(req.params.slug);
    setFlash(req, "success", "Product reset to its original details.");
    res.redirect("/admin/products/" + req.params.slug + "/edit");
  })
);

// ----- Admin: collections (rename + bulk move) -----

app.get("/admin/collections", requireAdmin, (req, res) => {
  res.render("admin/collections", {
    collections: getCollections(),
    products: getAllProducts(),
    categories: getTypeOptions(),
  });
});

app.post(
  "/admin/collections/rename",
  requireAdmin,
  wrap(async (req, res) => {
    await renameCategory(req.body.from, req.body.to);
    setFlash(req, "success", `Type "${req.body.from}" renamed to "${req.body.to}".`);
    res.redirect("/admin/collections");
  })
);

app.post(
  "/admin/collections/move",
  requireAdmin,
  wrap(async (req, res) => {
    let slugs = req.body.slugs || [];
    if (!Array.isArray(slugs)) slugs = [slugs];
    slugs = slugs.filter(Boolean);
    const target = (req.body.target === "__new__" ? req.body.newCategory : req.body.target) || "";
    if (!slugs.length || !target.trim()) {
      setFlash(req, "error", "Select at least one piece and a type to move them to.");
      return res.redirect(req.get("referer") || "/admin/collections");
    }
    await moveProductsToCategory(slugs, target);
    setFlash(req, "success", `${slugs.length} piece(s) moved to "${target.trim()}".`);
    res.redirect(req.get("referer") || "/admin/collections");
  })
);

// ----- Admin: contact messages -----

app.get(
  "/admin/messages",
  requireAdmin,
  wrap(async (req, res) => {
    const allMessages = await messages.readAll();
    res.render("admin/messages", {
      messages: allMessages,
      unreadCount: allMessages.filter((m) => !m.read).length,
    });
  })
);

app.post(
  "/admin/messages/:id/read",
  requireAdmin,
  wrap(async (req, res) => {
    await messages.markRead(req.params.id);
    res.redirect(req.get("referer") || "/admin");
  })
);

app.post(
  "/admin/messages/:id/delete",
  requireAdmin,
  wrap(async (req, res) => {
    await messages.remove(req.params.id);
    setFlash(req, "success", "Message deleted.");
    res.redirect(req.get("referer") || "/admin/messages");
  })
);

// ---------- Errors (e.g. bad upload) ----------
app.use((err, req, res, next) => {
  console.error(err);
  if (req.path.startsWith("/api/")) {
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
  const msg =
    err && err.code === "LIMIT_FILE_SIZE"
      ? "That image is too large (max 6 MB)."
      : (err && err.message) || "Something went wrong.";
  if (req.path.startsWith("/admin")) {
    setFlash(req, "error", msg);
    return res.redirect(req.get("referer") || "/admin");
  }
  res.status(500).render("404");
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
        await db.ensureAdmin({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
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
  payments.setDbReady(dbReady);

  if (dbReady) await products.init();

  app.listen(PORT, () => {
    console.log(`Razzle Dazzle Studios running at http://localhost:${PORT}`);
  });
}

start();
