const db = require("../db");

function attachLocals(req, res, next) {
  res.locals.currentUser = req.session.userId ? db.toPublicUser(db.findById(req.session.userId)) : null;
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
    return res.redirect("/admin/login");
  }
  next();
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

module.exports = { attachLocals, requireAuth, requireAdmin, setFlash };
