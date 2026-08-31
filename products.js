const fs = require("fs");
const path = require("path");

const { getDb } = require("./mongo");

const DATA_DIR = path.join(__dirname, "data");
const MANIFEST_PATH = path.join(DATA_DIR, "image-manifest.json");

// The catalog is derived from the static image manifest. Admin edits are stored
// in MongoDB:
//   productOverrides  -> one doc per slug ({ _id: slug, name?, category?, price?, description?, image?, gallery? })
//   categoryRenames   -> one doc per rename ({ _id: <from>, to: <to> })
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

const TYPE_SUFFIX = ["Necklace", "Necklace Set", "Statement Necklace", "Bridal Necklace", "Layered Necklace"];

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

function baseProduct(entry, i) {
  const pool = NAME_POOL[entry.color] || NAME_POOL.Gold;
  const name = seededPick(pool, i);
  const suffix = seededPick(TYPE_SUFFIX, i * 7 + 3);
  const basePrice = 8500 + ((i * 733) % 21000);
  const price = Math.round(basePrice / 50) * 50;
  return {
    slug: entry.slug,
    id: entry.slug,
    name: `${name} ${suffix}`,
    color: entry.color,
    category: entry.color,
    image: entry.file,
    gallery: [],
    hero: entry.hero,
    price,
    currency: "INR",
    featured: Boolean(entry.hero),
    description:
      `Hand-finished ${entry.color.toLowerCase()}-tone piece from the Razzle Dazzle Studios atelier, ` +
      `strung and set by our in-house jewellers. Each piece is one-of-one, so once it's gone, it's gone.`,
  };
}

// ---- Mongo collections -----------------------------------------------------

async function overridesCol() {
  return (await getDb()).collection("productOverrides");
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

function buildFrom(manifest, overrides, renames) {
  return manifest.map((entry, i) => {
    const base = baseProduct(entry, i);
    const ov = overrides[entry.slug] || {};
    const merged = { ...base, ...ov };
    merged.gallery = Array.isArray(ov.gallery) ? ov.gallery : [];
    merged.price = toPrice(merged.price, base.price);
    merged.category = resolveCategory(merged.category, renames) || base.category;
    merged.edited = Object.keys(ov).length > 0;
    return merged;
  });
}

async function rebuildCache() {
  const [overrides, renames] = await Promise.all([readOverrides(), readRenames()]);
  _cache = buildFrom(readManifest(), overrides, renames);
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

function getProducts() {
  if (!_cache) _cache = buildFrom(readManifest(), {}, {});
  return _cache;
}

function getProductBySlug(slug) {
  return getProducts().find((p) => p.slug === slug);
}

function getCategories() {
  return Array.from(new Set(getProducts().map((p) => p.category))).sort();
}

function getCollections() {
  const map = new Map();
  for (const p of getProducts()) {
    const c = map.get(p.category) || { name: p.category, count: 0, value: 0 };
    c.count += 1;
    c.value += p.price;
    map.set(p.category, c);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Mutations (admin) ---------------------------------------------------

const EDITABLE_FIELDS = ["name", "category", "description", "image"];

async function updateProduct(slug, fields) {
  const set = {};
  for (const key of EDITABLE_FIELDS) {
    const val = fields[key];
    if (typeof val === "string" && val.trim() !== "") set[key] = val.trim();
  }
  if (fields.price !== undefined && String(fields.price).trim() !== "") {
    const current = getProductBySlug(slug);
    set.price = toPrice(fields.price, current ? current.price : 0);
  }
  if (Object.keys(set).length) {
    await (await overridesCol()).updateOne({ _id: slug }, { $set: set }, { upsert: true });
  }
  await rebuildCache();
}

async function setGallery(slug, gallery) {
  await (await overridesCol()).updateOne({ _id: slug }, { $set: { gallery } }, { upsert: true });
  await rebuildCache();
}

async function addGalleryImages(slug, urls) {
  if (!urls || !urls.length) return;
  const current = (getProductBySlug(slug) || {}).gallery || [];
  await setGallery(slug, [...current, ...urls]);
}

async function removeGalleryImage(slug, url) {
  const current = (getProductBySlug(slug) || {}).gallery || [];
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
  getProductBySlug,
  getCategories,
  getCollections,
  updateProduct,
  addGalleryImages,
  removeGalleryImage,
  resetProduct,
  renameCategory,
  moveProductsToCategory,
};
