const db = require("../db");

async function attachLocals(req, res, next) {
  try {
    res.locals.currentUser = req.session.userId
      ? db.toPublicUser(await db.findById(req.session.userId))
      : null;
  } catch (err) {
    res.locals.currentUser = null;
  }
  res.locals.isAdmin = Boolean(req.session.isAdmin);
  res.locals.flash = req.session.flash || null;
  req.session.flash = null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    req.session.flash = { type: "error", message: "Please sign in to continue." };
    return res.redirect("/login?next=" + encodeURIComponent(req.originalUrl));
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    // Uploads from the admin pages ask for JSON: tell them plainly instead of redirecting.
    if (req.accepts(["html", "json"]) === "json") {
      return res.status(401).json({ error: "You were signed out. Open the admin login in a new tab, sign in, then try again — your photos are still here." });
    }
    return res.redirect("/admin/login");
  }
  next();
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

module.exports = { attachLocals, requireAuth, requireAdmin, setFlash };
