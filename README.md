# Razzle Dazzle Studios

Fine jewelry showcase site: gold-themed animated storefront, real customer accounts, a shopping cart, and an admin dashboard. Data is stored in **MongoDB**.

## Run it

```
npm install
cp .env.example .env      # then fill in MONGODB_URI
npm start
```

Then open http://localhost:3000

## Environment (`.env`)

| Var | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string (Atlas: Connect → Drivers) |
| `MONGODB_DB` | Database name (default `razzle_dazzle`) |
| `PORT` | HTTP port (default `3000`) |
| `SESSION_SECRET` | Optional; falls back to `data/.session-secret` |

`.env` is git-ignored. If `mongodb+srv://` fails with `querySrv ECONNREFUSED`, your
network blocks DNS SRV lookups — `mongo.js` auto-retries via public DNS; otherwise
use the non-SRV connection string from Atlas.

Check connectivity any time: `node scripts/mongo-check.js`

## Accounts

- **Customers**: sign up at `/register` (passwords hashed with bcrypt). Sign in at
  `/login`, manage a wishlist and see cart-ready pieces at `/account`.
- **Admin**: `/admin/login` — email `admin@admin.com`, password `admin123`. Seeded into the
  MongoDB `users` collection on first boot; change the password in the DB for
  anything real. The dashboard covers customers, contact-form messages, a full
  catalog editor, and collection management.

## Cart & checkout

- Every piece has **Add to Cart** (session cart, no login needed) and **Buy Now**
  (adds the piece and opens the cart).
- Cart lives at `/cart`; its **Buy Now** button pays via Razorpay Standard Checkout:
  - `POST /api/create-order` — builds a Razorpay order from the session cart (amount is
    computed server-side from catalog prices) and records it in the `orders` collection.
  - `POST /api/verify-payment` — checks `HMAC-SHA256(order_id|payment_id, KEY_SECRET)`;
    only a matching signature marks the order `paid` and clears the cart.
  - Requires `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env`. Without them, Buy Now
    falls back to the disabled "coming soon" state.

## Admin dashboard

- **Catalog** — edit any piece: name, collection, price, description, main image
  (upload or URL), and a gallery of extra images. Reset a piece to its original.
- **Collections** — rename a collection site-wide, or bulk-move pieces between
  collections (also new collections).
- **Messages** — every contact-form submission, mark read / reply / delete.

## Content

- 55 product photos in `public/images/products/`, generated from the raw photos via
  `scripts/process_images.py` (Pillow) and tagged by dominant color for the
  category filters. Re-run that script if you swap in new source photos.
- Base product names/prices are generated per photo in `products.js`; admin edits
  layer on top and are stored in MongoDB (`productOverrides`, `categoryRenames`).
- Uploaded images go to `public/uploads/` (git-ignored).

## Data model (MongoDB collections)

| Collection | Contents |
| --- | --- |
| `users` | customer accounts + seeded admin (`role`) |
| `messages` | contact-form submissions |
| `productOverrides` | per-piece admin edits (`_id` = slug) |
| `categoryRenames` | collection renames (`_id` = old name, `to` = new) |
| `sessions` | login sessions (connect-mongo) |

Reset all app data (keeps admin): `node scripts/db-reset.js`
