# Razzle Dazzle Studios

Fine jewelry showcase site: gold-themed animated storefront, real customer accounts, and an admin dashboard.

## Run it

```
npm install
npm start
```

Then open http://localhost:3000

## Accounts

- **Customers**: sign up for real at `/register` — passwords are hashed (bcrypt) and stored in `data/users.json`. Sign in at `/login`, manage a wishlist at `/account`.
- **Admin**: go to `/admin/login` — username `admin`, password `admin123`. The dashboard lists every registered customer, every contact-form message, and a catalog overview.

## Content

- 55 product photos live in `public/images/products/`, generated from the raw photos in `sigi ma` via `scripts/process_images.py` (Pillow) — cropped to remove screenshot chrome/watermarks, enhanced, and tagged by dominant color for the category filters. Re-run that script if you swap in new source photos.
- Product names/prices in `products.js` are placeholder catalog copy generated from each photo's color tag — edit that file to use real names/prices/descriptions.

## Data

`data/users.json` and `data/messages.json` are plain JSON files (no database server needed). Delete their contents (`[]`) to reset.
