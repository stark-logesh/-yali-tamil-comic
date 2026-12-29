# YALI Physical Comic Store (யாளியின் தொகுப்பு)

Traditional Tamil heritage-inspired physical comic store powered by **Node.js + Express + SQLite** (`node:sqlite`) and **Cloudinary** image uploads, using **WhatsApp-only ordering**.

## Included
- **Storefront (`/`)**
  - Official YALI BOOKS catalogue (`யாளியின் யுகம்`, `யாளியின் போர்`, `KARUVATHA`, `The Divine Doctor`, and `யாளியின் ஆட்டம்`) with cover art, live stock counts, prices, and ISBN/format details
  - **English / தமிழ்** bilingual language toggle
  - **Look Inside** interactive sample-page preview reader for each book
  - **WhatsApp-Only Ordering (`+91 82201 93588`):**
    - Every book card, the Book Details modal, and the 4-Book Collection bundle include a quantity picker and an **Order via WhatsApp** button.
    - Clicking opens WhatsApp (`https://wa.me/918220193588?text=...`) with a prefilled message containing the book name, price, quantity, and total. No orders are stored in the website database.
  - **Customer Enquiry Form** saved directly to SQLite (with `mailto:mohanavelanllb@zohomail.in` fallback)
- **Seller Admin Dashboard (`/admin`)**
  - Session-authenticated portal (`HttpOnly` signed cookie, `scrypt` password hash)
  - **Books & Stock** management: edit price, stock, ISBN, visibility, add new volumes, or delete books
  - **Cloudinary Book Image Management:** upload, preview before saving, replace, delete covers and multiple sample pages, and rearrange sample page order (`↑`/`↓`)
  - **Customer Enquiries** inbox

## Setup & Run Locally
1. Copy `.env.example` to `.env` and configure:
   - `ADMIN_PASSWORD` and `SESSION_SECRET`
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` (from your Cloudinary Dashboard — never commit `.env` or hardcode secrets)
2. Install dependencies and run tests:
   ```bash
   npm install
   npm test
   ```
3. Start the server:
   ```bash
   npm start
   ```
4. Open:
   - Storefront: `http://localhost:8080`
   - Seller Admin: `http://localhost:8080/admin` (default dev credentials if `.env` is unset: `admin` / `yali-admin-2026` — change before production!)

## Deploying on Render Free ($0/month)
Includes [`render.yaml`](./render.yaml) configured for Render's Free Node Web Service:
- **Build Command:** `npm install`
- **Start Command:** `npm start` (reads Render's `PORT` environment variable and listens on `0.0.0.0`)
- **Health Check Path:** `/healthz`
- **Node Version:** `>=22.13.0` (`engines.node` in `package.json`, required for built-in `node:sqlite`)
- **Environment Variables:** Set `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in the Render Dashboard.

### Important Render Free Limitations
1. **SQLite database is NOT permanently stored:** Render Free uses an **ephemeral filesystem** (persistent disks require a paid plan). Your SQLite file (`data/yali.db`) resets to the seeded catalogue whenever you redeploy, restart, or Render replaces the container. Uploaded images stay stored in **Cloudinary**, while SQLite book edits/enquiries reset on container rebuild unless you later attach a persistent DB.
2. **Sleep after inactivity:** Render Free services spin down after 15 minutes with no traffic, so the first visitor after idle time waits ~30–50 seconds for the server to wake up.
