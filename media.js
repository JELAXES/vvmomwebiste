const { Binary } = require("mongodb");
const { getDb, toObjectId } = require("./mongo");

// Admin-uploaded photos are stored in MongoDB (`media` collection) instead of on
// disk, so they survive redeploys on hosts with ephemeral filesystems. They are
// served at /media/<id>. The browser shrinks photos before upload (public/js/admin.js),
// so documents stay well under MongoDB's 16 MB limit.

const PREFIX = "/media/";
const MAX_BYTES = 8 * 1024 * 1024;

async function col() {
  return (await getDb()).collection("media");
}

/** Detect the real image type from the file's first bytes (never trust the browser). */
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.slice(0, 4).toString("ascii") === "GIF8") return "image/gif";
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.slice(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.slice(8, 12).toString("ascii");
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (brand === "heic" || brand === "heix" || brand === "mif1") return "image/heic";
  }
  return null;
}

class UploadError extends Error {}

/** Throw an UploadError unless `file` is an image browsers can show. Returns its type. */
function assertImage(file) {
  const type = sniffImageType(file && file.buffer);
  if (!type) throw new UploadError(`"${file && file.originalname}" isn't a JPG, PNG, WebP, GIF or AVIF image.`);
  if (type === "image/heic") {
    throw new UploadError(
      `"${file.originalname}" is an iPhone HEIC photo, which browsers can't show. ` +
        "Open the Add Pieces page in Safari (it converts automatically) or set the iPhone camera to “Most Compatible”."
    );
  }
  if (file.buffer.length > MAX_BYTES) throw new UploadError(`"${file.originalname}" is larger than 8 MB.`);
  return type;
}

/** Store one multer (memory storage) file and return its public URL. */
async function saveUpload(file) {
  const type = assertImage(file);
  const { insertedId } = await (await col()).insertOne({
    contentType: type,
    data: new Binary(file.buffer),
    size: file.buffer.length,
    filename: String(file.originalname || "").slice(0, 120),
    createdAt: new Date(),
  });
  return PREFIX + insertedId.toHexString();
}

async function saveUploads(files) {
  const urls = [];
  for (const f of files || []) urls.push(await saveUpload(f));
  return urls;
}

// Small in-process cache so popular images don't hit the database on every request.
const cache = new Map();
let cacheBytes = 0;
const CACHE_LIMIT = 48 * 1024 * 1024;

function remember(id, doc) {
  if (doc.size > 4 * 1024 * 1024) return;
  cache.set(id, doc);
  cacheBytes += doc.size;
  for (const [key, val] of cache) {
    if (cacheBytes <= CACHE_LIMIT) break;
    cache.delete(key);
    cacheBytes -= val.size;
  }
}

/** { contentType, body } for /media/:id, or null. */
async function load(id) {
  if (cache.has(id)) {
    const hit = cache.get(id);
    cache.delete(id); // refresh LRU position
    cache.set(id, hit);
    return hit;
  }
  const _id = toObjectId(id);
  if (!_id) return null;
  const doc = await (await col()).findOne({ _id });
  if (!doc) return null;
  const out = { contentType: doc.contentType, body: Buffer.from(doc.data.buffer), size: doc.size };
  remember(id, out);
  return out;
}

function idFromUrl(url) {
  const s = String(url || "");
  return s.startsWith(PREFIX) ? s.slice(PREFIX.length) : null;
}

/** Delete uploaded images in `urls` that no piece references any more. */
async function removeUnreferenced(urls, referenced) {
  const ids = (urls || [])
    .filter((u) => !referenced.has(u))
    .map(idFromUrl)
    .map((id) => toObjectId(id))
    .filter(Boolean);
  if (!ids.length) return;
  try {
    await (await col()).deleteMany({ _id: { $in: ids } });
    for (const id of ids) {
      const key = id.toHexString();
      const hit = cache.get(key);
      if (hit) {
        cacheBytes -= hit.size;
        cache.delete(key);
      }
    }
  } catch (err) {
    console.error("Media cleanup failed:", err.message);
  }
}

module.exports = { assertImage, saveUpload, saveUploads, load, removeUnreferenced, UploadError, MAX_BYTES };
