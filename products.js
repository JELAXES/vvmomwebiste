const fs = require("fs");
const path = require("path");

const { getDb } = require("./mongo");

const DATA_DIR = path.join(__dirname, "data");
const MANIFEST_PATH = path.join(DATA_DIR, "image-manifest.json");

// The catalog is the static image manifest plus pieces the admin adds. All admin
// data lives in MongoDB:
//   productOverrides  -> one doc per slug ({ _id: slug, name?, category?, color?, price?,
//                        description?, image?, gallery?, featured?, hidden? })
//   customProducts    -> pieces created from the admin panel (same fields + createdAt)
//   categoryRenames   -> one doc per rename ({ _id: <from>, to: <to> })
// `category` is the product *type* (Necklaces, Earrings, ...); `color` is the stone/colour.
// A synchronous in-memory cache is rebuilt from Mongo on boot and after each edit
// so all the read paths (routes, EJS) stay synchronous.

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
};

// Types the admin can always pick from, even before any piece uses them.
const DEFAULT_TYPES = [
  "Necklaces", "Long Necklaces", "Multi-Strand", "Pendant Necklaces", "Chokers",
  "Earrings", "Bangles", "Bracelets", "Rings", "Sets",
];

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
    `strung and set by our in-house jewellers. Each piece is one-of-one, so once it's gone, it's gone.`
  );
}

function baseProduct(entry, i) {
  const type = entry.type || "Necklaces";
  const pool = NAME_POOL[entry.color] || NAME_POOL.Gold;
  const suffix = seededPick(TYPE_SUFFIX[type] || ["Necklace"], i * 7 + 3);
  const basePrice = 8500 + ((i * 733) % 21000);
  return {
    slug: entry.slug,
    id: entry.slug,
    name: entry.name || `${seededPick(pool, i)} ${suffix}`,
    color: entry.color,
    category: type,
    image: entry.file,
    gallery: [],
    hero: entry.hero,
    price: entry.price || Math.round(basePrice / 50) * 50,
    currency: "INR",
    featured: Boolean(entry.hero),
    isNew: Boolean(entry.isNew),
    hidden: false,
    custom: false,
    description: entry.description || defaultDescription(entry.color),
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
  merged.edited = Object.keys(ov).length > 0;
  return merged;
}

function buildFrom(manifest, overrides, renames, customs = []) {
  const fromManifest = manifest.map((entry, i) => merge(baseProduct(entry, i), overrides[entry.slug] || {}, renames));
  const fromAdmin = customs
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .map((doc) => merge(customBase(doc), overrides[doc._id] || {}, renames));
  // Newest pieces first: admin-added, then manifest pieces flagged new, then the rest.
  const all = [...fromAdmin, ...fromManifest];
  return [...all.filter((p) => p.isNew), ...all.filter((p) => !p.isNew)];
}

async function rebuildCache() {
  const [overrides, renames, customs] = await Promise.all([
    readOverrides(),
    readRenames(),
    customCol().then((c) => c.find().toArray()),
  ]);
  _cache = buildFrom(readManifest(), overrides, renames, customs);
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

/** Types that have at least one visible piece (public filters). */
function getCategories() {
  return Array.from(new Set(getProducts().map((p) => p.category))).sort();
}

/** Types offered in admin pickers: in-use types plus the defaults. */
function getTypeOptions() {
  const used = getAllProducts().map((p) => p.category);
  return Array.from(new Set([...DEFAULT_TYPES, ...used])).sort();
}

function getColors() {
  return Array.from(new Set(getAllProducts().map((p) => p.color).filter(Boolean))).sort();
}

function getCollections() {
  const map = new Map();
  for (const p of getAllProducts()) {
    const c = map.get(p.category) || { name: p.category, count: 0, value: 0 };
    c.count += 1;
    c.value += p.price;
    map.set(p.category, c);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Mutations (admin) ---------------------------------------------------

const EDITABLE_FIELDS = ["name", "category", "color", "description", "image"];
const FLAG_FIELDS = ["featured", "hidden", "isNew"];

async function updateProduct(slug, fields) {
  const current = getAnyProductBySlug(slug);
  const set = {};
  for (const key of EDITABLE_FIELDS) {
    const val = fields[key];
    if (typeof val === "string" && val.trim() !== "") set[key] = val.trim();
  }
  if (fields.price !== undefined && String(fields.price).trim() !== "") {
    set.price = toPrice(fields.price, current ? current.price : 0);
  }
  for (const key of FLAG_FIELDS) {
    if (fields[key] === undefined) continue;
    const val = Boolean(fields[key]);
    if (!current || current[key] !== val) set[key] = val;
  }
  if (Object.keys(set).length) {
    await (await overridesCol()).updateOne({ _id: slug }, { $set: set }, { upsert: true });
  }
  await rebuildCache();
}

function slugify(name) {
  const base = String(name || "piece")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "piece";
  let slug = base === "new" ? "new-piece" : base; // "/admin/products/new" is a route
  for (let n = 2; getAnyProductBySlug(slug); n++) slug = `${base}-${n}`;
  return slug;
}

async function createProduct(fields) {
  const slug = slugify(fields.name);
  const doc = {
    _id: slug,
    name: String(fields.name || "").trim() || "Untitled piece",
    category: String(fields.category || "").trim() || "Necklaces",
    color: String(fields.color || "").trim(),
    price: toPrice(fields.price, 0),
    description: String(fields.description || "").trim() || defaultDescription(fields.color),
    image: fields.image || "",
    gallery: fields.gallery || [],
    featured: Boolean(fields.featured),
    createdAt: new Date(),
  };
  await (await customCol()).insertOne(doc);
  await rebuildCache();
  return slug;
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
};
