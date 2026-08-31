const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");

const db = require("./db");
const messages = require("./messages");
const { getProducts, getProductBySlug, getCategories } = require("./products");
const { attachLocals, requireAuth, requireAdmin, setFlash } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Persist a session secret across restarts so logins don't drop on every reload.
const SECRET_FILE = path.join(DATA_DIR, ".session-secret");
let SESSION_SECRET;
if (fs.existsSync(SECRET_FILE)) {
  SESSION_SECRET = fs.readFileSync(SECRET_FILE, "utf-8").trim();
} else {
  SESSION_SECRET = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(SECRET_FILE, SESSION_SECRET, "utf-8");
}

const ADMIN_USERNAME = "admin";
const ADMIN_PASSWORD_HASH = bcrypt.hashSync("admin123", 10);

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
  })
);
app.use(attachLocals);
app.use((req, res, next) => {
  res.locals.siteName = "Razzle Dazzle Studios";
  res.locals.currentPath = req.path;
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

app.post("/wishlist/:slug/toggle", requireAuth, (req, res) => {
  db.toggleWishlist(req.session.userId, req.params.slug);
  res.redirect(req.get("referer") || "/collection");
});

app.get("/about", (req, res) => res.render("about"));

app.get("/contact", (req, res) => res.render("contact"));

app.post("/contact", (req, res) => {
  const { name, email, subject, message } = req.body;
  if (!name || !email || !message) {
    setFlash(req, "error", "Please fill in your name, email, and message.");
    return res.redirect("/contact");
  }
  messages.addMessage({ name, email, subject, message });
  setFlash(req, "success", "Thank you — your message has been sent. We'll be in touch soon.");
  res.redirect("/contact");
});

// ---------- Customer accounts ----------

app.get("/register", (req, res) => {
  if (req.session.userId) return res.redirect("/account");
  res.render("register", { formError: null, values: {} });
});

app.post("/register", (req, res) => {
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
    const user = db.createUser({ name: name.trim(), email: email.trim(), password });
    req.session.userId = user.id;
    setFlash(req, "success", `Welcome to Razzle Dazzle Studios, ${user.name}!`);
    res.redirect("/account");
  } catch (err) {
    res.render("register", { formError: err.message, values: req.body });
  }
});

app.get("/login", (req, res) => {
  if (req.session.userId) return res.redirect("/account");
  res.render("login", { formError: null, values: {}, next: req.query.next || "" });
});

app.post("/login", (req, res) => {
  const { email, password, next } = req.body;
  const user = db.findByEmail(email || "");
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
});

app.post("/logout", (req, res) => {
  req.session.userId = null;
  res.redirect("/");
});

app.get("/account", requireAuth, (req, res) => {
  const user = db.findById(req.session.userId);
  const wishlistProducts = getProducts().filter((p) => (user.wishlist || []).includes(p.slug));
  res.render("account", { user: db.toPublicUser(user), wishlistProducts });
});

// ---------- Admin ----------

app.get("/admin/login", (req, res) => {
  if (req.session.isAdmin) return res.redirect("/admin");
  res.render("admin/login", { formError: null });
});

app.post("/admin/login", (req, res) => {
  const { username, password } = req.body;
  const ok = username === ADMIN_USERNAME && bcrypt.compareSync(password || "", ADMIN_PASSWORD_HASH);
  if (!ok) {
    return res.render("admin/login", { formError: "Invalid admin credentials." });
  }
  req.session.isAdmin = true;
  res.redirect("/admin");
});

app.post("/admin/logout", (req, res) => {
  req.session.isAdmin = false;
  res.redirect("/admin/login");
});

app.get("/admin", requireAdmin, (req, res) => {
  const users = db.allUsersPublic().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const allMessages = messages.readAll();
  const products = getProducts();
  res.render("admin/dashboard", {
    users,
    messages: allMessages,
    products,
    stats: {
      totalUsers: users.length,
      totalProducts: products.length,
      totalMessages: allMessages.length,
      unreadMessages: allMessages.filter((m) => !m.read).length,
    },
  });
});

app.post("/admin/messages/:id/read", requireAdmin, (req, res) => {
  messages.markRead(req.params.id);
  res.redirect("/admin");
});

// ---------- 404 ----------
app.use((req, res) => res.status(404).render("404"));

app.listen(PORT, () => {
  console.log(`Razzle Dazzle Studios running at http://localhost:${PORT}`);
});
