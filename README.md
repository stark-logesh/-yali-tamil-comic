# YALI Physical Comic Store (யாளியின் தொகுப்பு)

Traditional Tamil heritage-inspired physical comic store powered by **Node.js + Express + SQLite** (`node:sqlite`).

## Included
- **Storefront (`/`)**
  - Official Yali Comics Series (`யாளியின் தொகுப்பு`) catalogue (`யாளியின் யுகம்`, `யாளியின் போர்`, `யாளியின் ஆட்டம்`) with cover art, live stock counts, and ISBN/format details
  - **English / தமிழ்** bilingual language toggle
  - **Look Inside** interactive sample-page preview reader for each book
  - **Complete Yali Trilogy Bundle** (save ₹38 + free delivery) with automatic trilogy discount & free-shipping progress meter (`₹40` standard shipping, **FREE** at `₹449+`)
  - **WhatsApp-First Order Flow (No Online Payment Gateway):**
    - Customers select physical books, enter delivery details, choose a payment preference (**Cash on Delivery** or **UPI / Bank Transfer via WhatsApp**), and submit an order request.
    - Orders are recorded in SQLite with a generated Order Reference (`YALI-...`), labeled as **Awaiting WhatsApp Confirmation** or **Awaiting Payment Arrangement** (never falsely marked paid), and shown in a printable invoice/summary modal with a pre-filled **Send order on WhatsApp** (`+91 82201 93588`) handoff button.
  - **Customer Order Tracking** (`Track Order` in header) & printable invoice receipt
  - **Customer Enquiry Form** saved directly to SQLite (with `mailto:mohanavelanllb@zohomail.in` fallback)
- **Seller Admin Dashboard (`/admin`)**
  - Session-authenticated portal (`HttpOnly` signed cookie, `scrypt` password hash)
  - Order fulfillment status (`PLACED` → `CONFIRMED` → `PACKED` → `SHIPPED` → `DELIVERED` / `CANCELLED` with automatic stock restore)
  - Manual payment status updates once confirmed/paid via WhatsApp, plus courier name & tracking number entry
  - Book price, stock, ISBN, active visibility management, adding new volumes, and deleting books
  - Customer enquiries inbox

## Setup & Run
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
