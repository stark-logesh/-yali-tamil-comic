# YALI Physical Comic Store (யாளியின் தொகுப்பு)

Traditional Tamil heritage-inspired physical comic store powered by **Node.js + Express + SQLite** (`node:sqlite`).

## Included
- **Storefront (`/`)**
  - Official Yali Comics Series (`யாளியின் தொகுப்பு`) catalogue (`யாளியின் யுகம்`, `யாளியின் போர்`, `யாளியின் ஆட்டம்`) with cover art, live stock counts, and ISBN/format details
  - **English / தமிழ்** bilingual language toggle
  - **Look Inside** interactive sample-page preview reader for each book
  - **Complete Yali Trilogy Bundle** (save ₹38 + free delivery) with automatic trilogy discount & free-shipping progress meter (`₹40` standard shipping, **FREE** at `₹449+`)
  - **WhatsApp-Only Order Flow (`AWAITING_CONFIRMATION`):**
    - Customers select physical books, enter delivery details, review quantities/subtotal/shipping, and submit an order request.
    - Orders are saved in SQLite with a unique Order Reference (`YALI-...`) and status `AWAITING_CONFIRMATION` (never marked paid automatically), shown in a printable invoice modal with a pre-filled **Send order on WhatsApp** (`+91 82201 93588`) handoff and copy fallback if WhatsApp cannot open.
  - **Customer Order Tracking** (`Track Order` in header) & printable invoice receipt
  - **Customer Enquiry Form** saved directly to SQLite (with `mailto:mohanavelanllb@zohomail.in` fallback)
- **Seller Admin Dashboard (`/admin`)**
  - Session-authenticated portal (`HttpOnly` signed cookie, `scrypt` password hash)
  - Order fulfillment status (`PLACED` → `CONFIRMED` → `PACKED` → `SHIPPED` → `DELIVERED` / `CANCELLED` with automatic stock restore)
  - Manual payment status updates once confirmed/paid via WhatsApp, plus courier name & tracking number entry
  - Book price, stock, ISBN, active visibility management, adding new volumes, and deleting books
  - Customer enquiries inbox

## Setup & Run Locally
1. Copy `.env.example` to `.env` and set a strong `ADMIN_PASSWORD` and `SESSION_SECRET`.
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
- **Environment Variables:** Set `ADMIN_USERNAME`, a strong `ADMIN_PASSWORD`, and `SESSION_SECRET` in the Render Dashboard.

### Important Render Free Limitations
1. **Database is NOT permanently stored:** Render Free has an **ephemeral filesystem** (persistent disks require a paid plan). Your SQLite file (`data/yali.db`) will reset to the seeded catalogue whenever you redeploy, restart, or Render replaces/restarts the container. Because orders are sent to WhatsApp (`+91 82201 93588`), your WhatsApp chat acts as your backup order log unless you later connect an external database (e.g. Postgres/Turso) or upgrade to a Render disk.
2. **Sleep after inactivity:** Render Free services spin down after 15 minutes with no traffic, so the first visitor after idle time waits ~30–50 seconds for the server to wake up.
3. **Monthly free usage limits:** Render Free includes limited monthly instance hours/bandwidth per workspace.
