# Razzle Dazzle Studios

Jewellery shop: a clean, Apple-style storefront, customer accounts, a bag and
Razorpay checkout, and an admin panel for pieces, photos, prices and orders.
Data lives in **MongoDB**.

## Run it

```
npm install
cp .env.example .env      # then fill in MONGODB_URI, ADMIN_EMAIL, ADMIN_PASSWORD, Razorpay keys
npm start
```

Then open http://localhost:3000

## Environment (`.env`)

| Var | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string (Atlas: Connect → Drivers) |
| `MONGODB_DB` | Database name (default `razzle_dazzle`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | The admin login. **Set both.** The password is re-applied on every start, so changing it here and restarting is how you change it. |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay API keys. `rzp_test_…` keys take no real money; `rzp_live_…` keys charge for real. |
| `PORT` | HTTP port (default `3000`) |
| `SESSION_SECRET` | Optional; falls back to `data/.session-secret` |

`.env` is git-ignored. If `mongodb+srv://` fails with `querySrv ECONNREFUSED`, your
network blocks DNS SRV lookups — `mongo.js` retries via public DNS; otherwise use
the non-SRV connection string from Atlas.

Check connectivity any time: `node scripts/mongo-check.js`

## Accounts

- **Customers** sign up at `/register` (bcrypt-hashed passwords), sign in at
  `/login`, and see their orders, saved delivery details and wishlist at `/account`.
- **Admin** signs in at `/admin/login` with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. If those
  aren't set the app falls back to a built-in default and the admin overview shows a
  red warning: the default is in this repository, so anyone could use it to read
  customers' phone numbers and addresses.

## Checkout

1. `/checkout` asks for **name, email, mobile number and delivery address** (checked in
   the browser and again on the server). Payment can't start without them.
2. `POST /api/create-order` prices the bag server-side, creates the Razorpay order
   (customer details go into the order's notes, so they also show in Razorpay's
   dashboard) and records it in `orders` as *Awaiting payment*.
3. Razorpay Checkout opens with the details prefilled.
4. `POST /api/verify-payment` checks `HMAC-SHA256(order_id|payment_id, KEY_SECRET)`; only
   a matching signature marks the order *Paid*, empties the bag and shows the
   confirmation page. Failed attempts are recorded too.

Signed-in customers get their details saved for next time.

## Admin panel (`/admin`)

- **Overview** — revenue, orders to send, awaiting payment, unread messages, plus
  reminders (placeholder prices, auto-generated names, watermarked photos, default
  admin password) and a ₹1 test payment.
- **Orders** — every checkout with the customer's name, phone, email and address
  (Call / WhatsApp / Email buttons). Filter by status, search, set the fulfilment
  stage (New → Packed → Shipped → Delivered / Cancelled) with a private note (e.g.
  courier and tracking number), ask Razorpay directly whether an *Awaiting payment*
  order was actually paid, and download everything as a spreadsheet (CSV).
- **Add pieces** — drop in several photos at once, give each a name, type, stone and
  price (or apply one to all), and publish. Big phone photos are shrunk in the browser
  before upload.
- **Catalog** — edit names, types, stones and prices right in the table, then *Save
  changes*. Tick pieces to hide/show them or move them to another type. *Edit* opens
  the full form: description, main photo, extra photos, Featured / New / In shop.
- **Types** — the shop's collections: Necklaces, Bracelets, Earrings and Sets (two or
  more matching pieces). Rename a type everywhere, or move pieces between types.
- **Messages** — contact-form messages: mark read, reply by email, delete.

## Content

- `public/images/products/` holds the original 86 photos; `data/image-manifest.json`
  lists each one with its type and stone (and, from 056 on, its name/description).
  `style` keeps the finer necklace style (Chokers, Long Necklaces…) for search and generated names.
  Pieces 016 and 027 are marked `hidden` because their photos carry other companies'
  watermarks.
- Pieces without a real name or price in the manifest get a generated name and a
  placeholder price (`products.js`); the admin overview counts these until they're
  replaced.
- Photos uploaded from the admin panel are stored in MongoDB (`media`) and served
  from `/media/<id>`, so they survive redeploys on hosts with no permanent disk.
- `scripts/process_images.py` was the original photo importer. Re-running it rewrites
  the manifest and drops pieces 056 onward, so add new pieces from the admin panel.

## Data model (MongoDB collections)

| Collection | Contents |
| --- | --- |
| `users` | customer accounts (+ saved contact details) and the admin (`role`) |
| `orders` | every checkout: items, amount, customer details, payment + fulfilment status |
| `media` | photos uploaded from the admin panel |
| `customProducts` | pieces added from the admin panel (`_id` = slug) |
| `productOverrides` | per-piece admin edits (`_id` = slug) |
| `categoryRenames` | type renames (`_id` = old name, `to` = new) |
| `messages` | contact-form submissions |
| `sessions` | login sessions (connect-mongo) |

Reset test data (keeps the admin and **never touches orders**): `node scripts/db-reset.js`
