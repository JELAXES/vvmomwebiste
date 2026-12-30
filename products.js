const fs = require("fs");
const path = require("path");

const { getDb } = require("./mongo");

const DATA_DIR = path.join(__dirname, "data");
const MANIFEST_PATH = path.join(DATA_DIR, "image-manifest.json");

// The catalog is the static image manifest plus pieces the admin adds. All admin
// data lives in MongoDB:
//   productOverrides  -> one doc per slug ({ _id: slug, name?, category?, color?, price?,
//                        description?, image?, gallery?, featured?, hidden?, isNew? })
//   customProducts    -> pieces created from the admin panel (same fields + createdAt)
//   categoryRenames   -> one doc per rename ({ _id: <from>, to: <to> })
// `category` is the product *type* the shop is organised by (see SHOP_TYPES); `color` is
// the stone/colour; `style` is the finer necklace style (Chokers, Long Necklaces, ...),
// used only for search and generated names.
// A synchronous in-memory cache is rebuilt from Mongo on boot and after each edit
// so all the read paths (routes, EJS) stay synchronous.
//
// Manifest pieces without a name/price get a generated placeholder. Those are
// flagged (namePlaceholder / pricePlaceholder) so the admin can see what still
// needs real details.

const NAME_POOL = {
  Emerald: ["Emerald Cascade", "Verdant Empress", "Emerald Rivage", "Jade Whisper Layers", "Emerald Veil"],
  Turquoise: ["Ocean Mist Heirloom", "Turquoise Reverie", "Aegean Drop", "Azure Cascade", "Lagoon Bloom"],
  Sapphire: ["Sapphire Nocturne", "Midnight Sapphire Muse", "Sapphire Drift", "Blue Velvet Aria"],
  Ruby: ["Ruby Ember", "Crimson Rosette", "Ruby Bloom Cascade", "Scarlet Heirloom", "Ruby Trellis"],
  Rose: ["Rose Quartz Sonnet", "Blush Petal Drape", "Rose Aria", "Dawn Blossom"],
  Amethyst: ["Amethyst Twilight", "Violet Reverie", "Amethyst Cascade", "Orchid Muse Layers"],
  Citrine: ["Citrine Sunbeam", "Golden Amber Bloom", "Citrine Aurora", "Honeyglow Cascade"],
  Gold: ["Golden Aurora", "Gilded Empress", "Golden Reverie", "Aurelia Cascade", "Golden Trellis"],
  Pearl: ["Pearl Sonnet", "Ivory Heirloom", "Pearl Cascade Muse", "Moonlit Pearl Drape", "Classic Pearl Aria"],
  Onyx: ["Onyx Nocturne", "Noir Heirloom", "Onyx Cascade", "Midnight Trellis"],
  Diamond: ["Diamond Whisper", "Brilliant Aria", "Diamond Muse", "Starlit Cascade"],
};

const TYPE_SUFFIX = {
  Necklaces: ["Necklace", "Statement Necklace", "Necklace"],
  "Multi-Strand": ["Layered Necklace", "Multi-Strand Necklace", "Bridal Necklace"],
  "Pendant Necklaces": ["Pendant Necklace", "Pendant Set"],
  "Long Necklaces": ["Long Necklace", "Mala"],
  Chokers: ["Choker Set", "Choker"],
  Earrings: ["Earrings", "Drop Earrings"],
  Sets: ["Necklace Set", "Necklace & Earrings Set"],
};

// The shop's collections, in display order. Always shown, even before any piece uses
// them. "Sets" are two or more matching pieces sold together. The admin can rename
// these or add further types.
const SHOP_TYPES = ["Necklaces", "Bracelets", "Earrings", "Sets"];

function seededPick(arr, seed) {
  return arr[seed % arr.length];
}

function toPrice(value, fallback) {
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}

function resolveCategory(name, renames) {
  const seen = new Set();
  let cur = name;
  while (renames[cur] && !seen.has(cur)) {
    seen.add(cur);
    cur = renames[cur];
  }
  return cur;
}

function defaultDescription(color) {
  return (
    `Hand-finished ${String(color || "gold").toLowerCase()}-tone piece from the Razzle Dazzle Studios atelier, ` +
    `strung and set by our in-house jewellers.`
  );
}

function baseProduct(entry, i) {
  const type = entry.type || "Necklaces";
  const pool = NAME_POOL[entry.color] || NAME_POOL.Gold;
  const suffixes = TYPE_SUFFIX[type === "Sets" ? type : entry.style || type] || ["Necklace"];
  const suffix = seededPick(suffixes, i * 7 + 3);
  const basePrice = 8500 + ((i * 733) % 21000);
  return {
    slug: entry.slug,
    id: entry.slug,
    name: entry.name || `${seededPick(pool, i)} ${suffix}`,
    color: entry.color,
    category: type,
    style: entry.style || "",
    image: entry.file,
    gallery: [],
    hero: entry.hero,
    price: entry.price || Math.round(basePrice / 500) * 500,
    currency: "INR",
    featured: Boolean(entry.hero),
    isNew: Boolean(entry.isNew),
    hidden: Boolean(entry.hidden),
    hiddenReason: entry.hiddenReason || "",
    custom: false,
    order: i, // manifest position: higher = added later
    description: entry.description || defaultDescription(entry.color),
    namePlaceholder: !entry.name,
    pricePlaceholder: !entry.price,
    descriptionPlaceholder: !entry.description,
  };
}

function customBase(doc) {
  const { _id, createdAt, ...rest } = doc;
  return {
    slug: _id,
    id: _id,
    name: "Untitled piece",
    color: "",
    category: "Necklaces",
    image: "",
    gallery: [],
    hero: null,
    price: 0,
    currency: "INR",
    featured: false,
    isNew: true,
    hidden: false,
    description: defaultDescription(rest.color),
    ...rest,
    custom: true,
    namePlaceholder: false,
    pricePlaceholder: !(Number(rest.price) > 0),
    descriptionPlaceholder: false,
    createdAt,
  };
}

// ---- Mongo collections -----------------------------------------------------

async function overridesCol() {
  return (await getDb()).collection("productOverrides");
}
async function customCol() {
  return (await getDb()).collection("customProducts");
}
async function renamesCol() {
  return (await getDb()).collection("categoryRenames");
}

async function readOverrides() {
  const docs = await (await overridesCol()).find().toArray();
  const map = {};
  for (const d of docs) {
    const { _id, ...rest } = d;
    map[_id] = rest;
  }
  return map;
}

async function readRenames() {
  const docs = await (await renamesCol()).find().toArray();
  const map = {};
  for (const d of docs) map[d._id] = d.to;
  return map;
}

// ---- Cache ---------------------------------------------------------------

let _cache = null;
let _renames = {};

function readManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return [];
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8"));
}

function merge(base, ov, renames) {
  const merged = { ...base, ...ov };
  merged.gallery = Array.isArray(ov.gallery) ? ov.gallery : base.gallery || [];
  merged.price = toPrice(merged.price, base.price);
  merged.category = resolveCategory(merged.category, renames) || base.category;
  merged.featured = Boolean(merged.featured);
  merged.hidden = Boolean(merged.hidden);
  merged.isNew = Boolean(merged.isNew);
  if (ov.name) merged.namePlaceholder = false;
  if (ov.price) merged.pricePlaceholder = false;
  if (ov.description) merged.descriptionPlaceholder = false;
  merged.edited = Object.keys(ov).length > 0;
  return merged;
}

function buildFrom(manifest, overrides, renames, customs = []) {
  // Newest first: pieces added from the admin panel (latest upload first), then
  // the manifest from its most recent photo batch back to the first.
  const fromAdmin = customs
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .map((doc) => merge(customBase(doc), overrides[doc._id] || {}, renames));
  const fromManifest = manifest
    .map((entry, i) => merge(baseProduct(entry, i), overrides[entry.slug] || {}, renames))
    .reverse();
  return [...fromAdmin, ...fromManifest];
}

async function rebuildCache() {
  const [overrides, renames, customs] = await Promise.all([
    readOverrides(),
    readRenames(),
    customCol().then((c) => c.find().toArray()),
  ]);
  _cache = buildFrom(readManifest(), overrides, renames, customs);
  _renames = renames;
  return _cache;
}

async function init() {
  try {
    await rebuildCache();
  } catch (err) {
    console.error("Product store init failed, serving manifest only:", err.message);
    _cache = buildFrom(readManifest(), {}, {});
  }
}

/** Every piece, including ones hidden from the shop (admin views). */
function getAllProducts() {
  if (!_cache) _cache = buildFrom(readManifest(), {}, {});
  return _cache;
}

/** Pieces visible in the public shop. */
function getProducts() {
  return getAllProducts().filter((p) => !p.hidden);
}

function getProductBySlug(slug) {
  return getProducts().find((p) => p.slug === slug);
}

function getAnyProductBySlug(slug) {
  return getAllProducts().find((p) => p.slug === slug);
}

/** The main types under their current names, so an admin rename carries through. */
function mainTypes() {
  return Array.from(new Set(SHOP_TYPES.map((t) => resolveCategory(t, _renames))));
}

/** Main types first, then any others the given pieces use, A-Z. */
function orderedTypes(list) {
  const main = mainTypes();
  const others = new Set(list.map((p) => p.category).filter((c) => !main.includes(c)));
  return [...main, ...Array.from(others).sort()];
}

/** Types for the public shop, with how many visible pieces each has. */
function getShopTypes() {
  const visible = getProducts();
  return orderedTypes(visible).map((name) => ({
    name,
    count: visible.filter((p) => p.category === name).length,
  }));
}

/** Types offered in admin pickers. */
function getTypeOptions() {
  return orderedTypes(getAllProducts());
}

function getColors() {
  return Array.from(new Set(getAllProducts().map((p) => p.color).filter(Boolean))).sort();
}

/** Every type with its piece count and total value (admin Types page). */
function getCollections() {
  const all = getAllProducts();
  return orderedTypes(all).map((name) => {
    const pieces = all.filter((p) => p.category === name);
    return { name, count: pieces.length, value: pieces.reduce((sum, p) => sum + p.price, 0) };
  });
}

/** Every image URL a piece still points at (used to clean up uploaded media). */
function referencedImages() {
  const refs = new Set();
  for (const p of getAllProducts()) {
    if (p.image) refs.add(p.image);
    for (const g of p.gallery || []) refs.add(g);
  }
  return refs;
}

// ---- Mutations (admin) ---------------------------------------------------

const EDITABLE_FIELDS = ["name", "category", "color", "description", "image"];
const FLAG_FIELDS = ["featured", "hidden", "isNew"];

/** The $set needed to apply `fields` to `current` (only real changes). */
function diffFields(current, fields) {
  const set = {};
  for (const key of EDITABLE_FIELDS) {
    const val = fields[key];
    if (typeof val !== "string" || val.trim() === "") continue;
    if (!current || current[key] !== val.trim()) set[key] = val.trim();
  }
  if (fields.price !== undefined && String(fields.price).trim() !== "") {
    const price = toPrice(fields.price, current ? current.price : 0);
    // Saving a placeholder price unchanged still confirms it as the real price.
    if (!current || current.price !== price || current.pricePlaceholder) set.price = price;
  }
  for (const key of FLAG_FIELDS) {
    if (fields[key] === undefined) continue;
    const val = Boolean(fields[key]);
    if (!current || current[key] !== val) set[key] = val;
  }
  return set;
}

async function updateProduct(slug, fields) {
  const set = diffFields(getAnyProductBySlug(slug), fields);
  if (Object.keys(set).length) {
    await (await overridesCol()).updateOne({ _id: slug }, { $set: set }, { upsert: true });
  }
  await rebuildCache();
}

/**
 * Apply many inline edits at once: rows is { slug: { name, category, color, price } }.
 * Returns how many pieces actually changed.
 */
async function bulkUpdate(rows) {
  const ops = [];
  for (const [slug, fields] of Object.entries(rows || {})) {
    const current = getAnyProductBySlug(slug);
    if (!current || !fields || typeof fields !== "object") continue;
    const set = diffFields(current, {
      name: fields.name,
      category: fields.category,
      color: fields.color,
      price: fields.price,
    });
    // Leave untouched placeholder prices alone unless the admin actually typed one.
    if (set.price !== undefined && current.pricePlaceholder && !fields.priceTouched && set.price === current.price) {
      delete set.price;
    }
    if (Object.keys(set).length) {
      ops.push({ updateOne: { filter: { _id: slug }, update: { $set: set }, upsert: true } });
    }
  }
  if (ops.length) await (await overridesCol()).bulkWrite(ops, { ordered: false });
  await rebuildCache();
  return ops.length;
}

async function setHidden(slugs, hidden) {
  const col = await overridesCol();
  const ops = (slugs || [])
    .filter((s) => getAnyProductBySlug(s))
    .map((slug) => ({ updateOne: { filter: { _id: slug }, update: { $set: { hidden: Boolean(hidden) } }, upsert: true } }));
  if (ops.length) await col.bulkWrite(ops, { ordered: false });
  await rebuildCache();
  return ops.length;
}

function slugify(name, taken = new Set()) {
  const base = String(name || "piece")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "piece";
  let slug = ["new", "bulk", "bulk-update", "bulk-visibility"].includes(base) ? `${base}-piece` : base;
  for (let n = 2; getAnyProductBySlug(slug) || taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

function newProductDoc(fields, slug, createdAt) {
  return {
    _id: slug,
    name: String(fields.name || "").trim() || "Untitled piece",
    category: String(fields.category || "").trim() || "Necklaces",
    color: String(fields.color || "").trim(),
    price: toPrice(fields.price, 0),
    description: String(fields.description || "").trim() || defaultDescription(fields.color),
    image: fields.image || "",
    gallery: fields.gallery || [],
    featured: Boolean(fields.featured),
    isNew: true,
    createdAt,
  };
}

async function createProduct(fields) {
  const slug = slugify(fields.name);
  await (await customCol()).insertOne(newProductDoc(fields, slug, new Date()));
  await rebuildCache();
  return slug;
}

/** Create several pieces in one go (the "Add pieces" page). Returns their slugs. */
async function createProducts(list) {
  const taken = new Set();
  const now = Date.now();
  // Later items get slightly earlier timestamps so the batch keeps its upload order.
  const docs = list.map((fields, i) => {
    const slug = slugify(fields.name, taken);
    taken.add(slug);
    return newProductDoc(fields, slug, new Date(now - i));
  });
  if (docs.length) await (await customCol()).insertMany(docs);
  await rebuildCache();
  return docs.map((d) => d._id);
}

async function deleteProduct(slug) {
  await (await customCol()).deleteOne({ _id: slug });
  await (await overridesCol()).deleteOne({ _id: slug });
  await rebuildCache();
}

async function setGallery(slug, gallery) {
  await (await overridesCol()).updateOne({ _id: slug }, { $set: { gallery } }, { upsert: true });
  await rebuildCache();
}

async function addGalleryImages(slug, urls) {
  if (!urls || !urls.length) return;
  const current = (getAnyProductBySlug(slug) || {}).gallery || [];
  await setGallery(slug, [...current, ...urls]);
}

async function removeGalleryImage(slug, url) {
  const current = (getAnyProductBySlug(slug) || {}).gallery || [];
  await setGallery(slug, current.filter((g) => g !== url));
}

async function resetProduct(slug) {
  await (await overridesCol()).deleteOne({ _id: slug });
  await rebuildCache();
}

async function renameCategory(from, to) {
  from = String(from || "").trim();
  to = String(to || "").trim();
  if (!from || !to || from === to) return;
  const col = await renamesCol();
  await col.updateMany({ to: from }, { $set: { to } });
  await col.updateOne({ _id: from }, { $set: { to } }, { upsert: true });
  await rebuildCache();
}

async function moveProductsToCategory(slugs, category) {
  category = String(category || "").trim();
  if (!category || !slugs || !slugs.length) return;
  const col = await overridesCol();
  await Promise.all(
    slugs.map((slug) => col.updateOne({ _id: slug }, { $set: { category } }, { upsert: true }))
  );
  await rebuildCache();
}

module.exports = {
  init,
  toPrice,
  getProducts,
  getAllProducts,
  getProductBySlug,
  getAnyProductBySlug,
  getShopTypes,
  getTypeOptions,
  getColors,
  getCollections,
  referencedImages,
  updateProduct,
  bulkUpdate,
  setHidden,
  createProduct,
  createProducts,
  deleteProduct,
  addGalleryImages,
  removeGalleryImage,
  resetProduct,
  renameCategory,
  moveProductsToCategory,
};
