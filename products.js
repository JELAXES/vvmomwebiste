const fs = require("fs");
const path = require("path");

const MANIFEST_PATH = path.join(__dirname, "data", "image-manifest.json");

// Deterministic, curated-sounding name generator per color family so the
// catalog reads as a real collection rather than raw filenames.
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

function loadProducts() {
  if (!fs.existsSync(MANIFEST_PATH)) return [];
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8"));

  return manifest.map((entry, i) => {
    const pool = NAME_POOL[entry.color] || NAME_POOL.Gold;
    const name = seededPick(pool, i);
    const suffix = seededPick(TYPE_SUFFIX, i * 7 + 3);
    const basePrice = 8500 + ((i * 733) % 21000); // deterministic pseudo-random price
    const price = Math.round(basePrice / 50) * 50;
    return {
      slug: entry.slug,
      id: entry.slug,
      name: `${name} ${suffix}`,
      color: entry.color,
      category: entry.color,
      image: entry.file,
      hero: entry.hero,
      price,
      currency: "INR",
      featured: Boolean(entry.hero),
      description:
        `Hand-finished ${entry.color.toLowerCase()}-tone piece from the Razzle Dazzle Studios atelier, ` +
        `strung and set by our in-house jewellers. Each piece is one-of-one, so once it's gone, it's gone.`,
    };
  });
}

let _cache = null;
function getProducts() {
  if (!_cache) _cache = loadProducts();
  return _cache;
}

function getProductBySlug(slug) {
  return getProducts().find((p) => p.slug === slug);
}

function getCategories() {
  const set = new Set(getProducts().map((p) => p.category));
  return Array.from(set).sort();
}

module.exports = { getProducts, getProductBySlug, getCategories };
