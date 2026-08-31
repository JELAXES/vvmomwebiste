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
const products = require("./products");
const {
  getProducts,
  getProductBySlug,
  getCategories,
  getCollections,
  updateProduct,
  addGalleryImages,
  removeGalleryImage,
  resetProduct,
  renameCategory,
  moveProductsToCategory,
} = products;
const { attachLocals, requireAuth, requireAdmin, setFlash } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_USERNAME = "admin";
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
app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 24 * 14 },
    store: mongo.isEnabled
      ? MongoStore.create({
          clientPromise: mongo.getClient(),
          dbName: mongo.DB_NAME,
          collectionName: "sessions",
          ttl: 60 * 60 * 24 * 14,
        })
      : undefined,
  })
);
app.use(wrap(attachLocals));
app.use((req, res, next) => {
  res.locals.siteName = "Razzle Dazzle Studios";
  res.locals.currentPath = req.path;
  res.locals.cartCount = cart.cartCount(req.session);
  next();
});

// ---------- Public site ----------

app.get("/", (req, res) => {
  const products = getProducts();
  const hero = products.filter((p) => p.hero);
  const featured = products.slice(0, 8);
  res.render("index", { hero, featured, products });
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
      (p) => p.name.toLowerCase().includes(needle) || p.category.toLowerCase().includes(needle)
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
    const user = await db.findByEmail(username || "");
    const ok = user && user.role === "admin" && db.verifyPassword(user, password || "");
    if (!ok) {
      return res.render("admin/login", { formError: "Invalid admin credentials." });
    }
    req.session.isAdmin = true;
    req.session.adminId = user.id;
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
    const users = (await db.allUsersPublic()).sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    const allMessages = await messages.readAll();
    const products = getProducts();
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
  let products = getProducts();
  if (category !== "All") products = products.filter((p) => p.category === category);
  if (q) {
    products = products.filter(
      (p) => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q) || p.slug.includes(q)
    );
  }
  res.render("admin/products", {
    products,
    allCount: getProducts().length,
    categories: getCategories(),
    activeCategory: category,
    q: req.query.q || "",
  });
});

app.get("/admin/products/:slug/edit", requireAdmin, (req, res) => {
  const product = getProductBySlug(req.params.slug);
  if (!product) return res.status(404).render("404");
  res.render("admin/product-edit", { product, categories: getCategories() });
});

app.post(
  "/admin/products/:slug",
  requireAdmin,
  uploadFields,
  wrap(async (req, res) => {
    const slug = req.params.slug;
    const product = getProductBySlug(slug);
    if (!product) return res.status(404).render("404");

    const fields = {
      name: req.body.name,
      category: req.body.category,
      price: req.body.price,
      description: req.body.description,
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
    products: getProducts(),
    categories: getCategories(),
  });
});

app.post(
  "/admin/collections/rename",
  requireAdmin,
  wrap(async (req, res) => {
    await renameCategory(req.body.from, req.body.to);
    setFlash(req, "success", `Collection "${req.body.from}" renamed to "${req.body.to}".`);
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
      setFlash(req, "error", "Select at least one piece and a destination collection.");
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
    try {
      await db.ensureIndexes();
      await db.ensureAdmin({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
      const r = await mongo.ping();
      console.log(r.ok ? `MongoDB connected (db: ${r.db})` : `MongoDB not connected: ${r.error}`);
    } catch (err) {
      console.error("MongoDB setup failed:", err.message);
    }
  } else {
    console.warn("MONGODB_URI not set — running without a database.");
  }

  await products.init();

  app.listen(PORT, () => {
    console.log(`Razzle Dazzle Studios running at http://localhost:${PORT}`);
  });
}

start();
