"""
Processes raw jewelry photos into a clean, uniform, professional product catalog:
- Trims edges asymmetrically to remove corner UI chrome (back-arrows, share icons, watermarks)
  that were baked into several source screenshots.
- Center-crops to a consistent 4:5 product-card ratio.
- Auto-enhances contrast/color/sharpness/brightness (phone photos in mixed lighting).
- Outputs uniform JPGs + a manifest.json with dominant color tag per image (for
  category/filter generation on the Node side) and a curated hero shortlist.
"""
import os
import json
from PIL import Image, ImageEnhance, ImageOps, ImageFilter

SRC_DIR = r"C:\Users\vishn\Downloads\sigi ma"
OUT_DIR = r"C:\Users\vishn\OneDrive\Desktop\coding\vvmomwebsite\public\images\products"
HERO_DIR = r"C:\Users\vishn\OneDrive\Desktop\coding\vvmomwebsite\public\images\hero"
MANIFEST = r"C:\Users\vishn\OneDrive\Desktop\coding\vvmomwebsite\data\image-manifest.json"

TARGET_W, TARGET_H = 1000, 1250  # 4:5
HERO_W, HERO_H = 1920, 1250

# Hand-picked, previously-verified clean/striking shots for the homepage hero rotator
HERO_PICKS = [
    "WhatsApp Image 2026-08-20 at 10.33.15 AM.jpeg",
    "WhatsApp Image 2026-08-20 at 10.33.17 AM.jpeg",
    "WhatsApp Image 2026-08-20 at 10.34.17 AM (2).jpeg",
    "WhatsApp Image 2026-08-20 at 10.34.18 AM (1).jpeg",
]

COLOR_NAMES = [
    ("Emerald",   (30, 90, 55)),
    ("Emerald",   (20, 110, 70)),
    ("Turquoise", (60, 160, 165)),
    ("Sapphire",  (35, 60, 130)),
    ("Ruby",      (150, 25, 45)),
    ("Rose",      (200, 90, 120)),
    ("Amethyst",  (120, 70, 150)),
    ("Citrine",   (210, 165, 40)),
    ("Gold",      (200, 165, 90)),
    ("Pearl",     (225, 215, 195)),
    ("Onyx",      (35, 35, 38)),
    ("Diamond",   (225, 225, 228)),
]


def nearest_color_name(rgb):
    best, best_d = "Gold", float("inf")
    for name, ref in COLOR_NAMES:
        d = sum((a - b) ** 2 for a, b in zip(rgb, ref))
        if d < best_d:
            best_d, best = d, name
    return best


def dominant_color(im):
    # Sample the central region, skip near-black/near-white/near-gray "background/skin" noise
    w, h = im.size
    crop = im.crop((int(w * 0.2), int(h * 0.15), int(w * 0.8), int(h * 0.85)))
    small = crop.resize((60, 60))
    buckets = {}
    for px in small.getdata():
        r, g, b = px[:3]
        mx, mn = max(r, g, b), min(r, g, b)
        sat = mx - mn
        if sat < 18:  # too gray/neutral to be a useful hue
            continue
        key = (r // 24, g // 24, b // 24)
        buckets[key] = buckets.get(key, 0) + 1
    if not buckets:
        return "Gold"
    key = max(buckets, key=buckets.get)
    rgb = (key[0] * 24 + 12, key[1] * 24 + 12, key[2] * 24 + 12)
    return nearest_color_name(rgb)


def smart_crop(im, target_ratio, top_bias=0.35):
    w, h = im.size
    # Asymmetric trim: corner overlays (back-arrow top-left, share icon bottom-right,
    # watermark text) sit within ~9% of the top/left and ~10% of the bottom/right edges.
    left = int(w * 0.07)
    right = int(w * 0.93)
    top = int(h * 0.055)
    bottom = int(h * 0.945)
    im = im.crop((left, top, right, bottom))

    w, h = im.size
    cur_ratio = w / h
    if cur_ratio > target_ratio:
        # too wide -> crop width, centered
        new_w = int(h * target_ratio)
        x0 = (w - new_w) // 2
        im = im.crop((x0, 0, x0 + new_w, h))
    else:
        # too tall -> crop height, biased toward top (pendant/necklace focal point)
        new_h = int(w / target_ratio)
        y0 = max(0, int((h - new_h) * top_bias))
        im = im.crop((0, y0, w, y0 + new_h))
    return im


def enhance(im):
    im = ImageOps.autocontrast(im, cutoff=1)
    im = ImageEnhance.Color(im).enhance(1.12)
    im = ImageEnhance.Contrast(im).enhance(1.08)
    im = ImageEnhance.Brightness(im).enhance(1.04)
    im = im.filter(ImageFilter.UnsharpMask(radius=1.4, percent=85, threshold=2))
    return im


def process_one(path, target_w, target_h, top_bias=0.35):
    im = Image.open(path).convert("RGB")
    im = ImageOps.exif_transpose(im)
    tag = dominant_color(im)
    cropped = smart_crop(im, target_w / target_h, top_bias=top_bias)
    resized = cropped.resize((target_w, target_h), Image.LANCZOS)
    final = enhance(resized)
    return final, tag


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(HERO_DIR, exist_ok=True)
    files = sorted(f for f in os.listdir(SRC_DIR) if f.lower().endswith((".jpg", ".jpeg", ".png")))

    manifest = []
    for i, fname in enumerate(files, start=1):
        src = os.path.join(SRC_DIR, fname)
        slug = f"jewel-{i:03d}"
        final, tag = process_one(src, TARGET_W, TARGET_H)
        out_path = os.path.join(OUT_DIR, f"{slug}.jpg")
        final.save(out_path, "JPEG", quality=88, optimize=True)

        hero_slug = None
        if fname in HERO_PICKS:
            hfinal, _ = process_one(src, HERO_W, HERO_H, top_bias=0.15)
            hero_slug = f"{slug}-hero"
            hfinal.save(os.path.join(HERO_DIR, f"{hero_slug}.jpg"), "JPEG", quality=90, optimize=True)

        manifest.append({
            "slug": slug,
            "file": f"/images/products/{slug}.jpg",
            "hero": f"/images/hero/{hero_slug}.jpg" if hero_slug else None,
            "color": tag,
            "source": fname,
        })
        print(f"[{i}/{len(files)}] {fname} -> {slug}.jpg  color={tag}" + ("  [HERO]" if hero_slug else ""))

    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"\nDone. {len(manifest)} images processed. Manifest -> {MANIFEST}")


if __name__ == "__main__":
    main()
