const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const multer = require("multer");
const { initDatabase, verifyPassword } = require("./db");
const { MAX_IMAGE_BYTES, validateImageFile, createCloudinaryService } = require("./cloudinaryUpload");

if (typeof process.loadEnvFile === "function" && fs.existsSync(path.join(__dirname, ".env"))) {
  process.loadEnvFile(path.join(__dirname, ".env"));
}

const VALID_ORDER_STATUSES = ["PLACED", "CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED"];
const VALID_PAYMENT_STATUSES = ["AWAITING_CONFIRMATION", "PAID", "FAILED", "REFUNDED", "AWAITING_PAYMENT", "COD_PENDING", "PENDING"];
const COOKIE_NAME = "yali_admin_session";

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function signSession(payloadObj, secret) {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifySession(token, secret) {
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  const expectedSig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function formatBookRow(row) {
  return {
    id: row.id,
    title_ta: row.title_ta,
    title_en: row.title_en,
    tag: row.tag,
    price: row.price,
    original_price: row.original_price || 0,
    offer_badge: row.offer_badge || "",
    pages: row.pages || 0,
    coming_soon: Boolean(row.coming_soon),
    format: row.format,
    genre: row.genre,
    language: row.language,
    isbn: row.isbn,
    cover_url: row.cover_url,
    cover_public_id: row.cover_public_id || "",
    description_en: row.description_en,
    description_ta: row.description_ta,
    sample_pages: safeJsonParse(row.sample_pages_json, []),
    stock: row.stock,
    active: Boolean(row.active),
    sort_order: row.sort_order
  };
}

function formatBundleRow(row, booksById) {
  const bookIds = safeJsonParse(row.book_ids_json, []);
  const regularPrice = bookIds.reduce((sum, id) => sum + (booksById.get(id)?.price || 0), 0);
  return {
    id: row.id,
    title_ta: row.title_ta,
    title_en: row.title_en,
    badge: row.badge,
    description_en: row.description_en,
    description_ta: row.description_ta,
    book_ids: bookIds,
    bundle_price: row.bundle_price,
    regular_price: regularPrice,
    savings: Math.max(0, regularPrice - row.bundle_price),
    active: Boolean(row.active)
  };
}

function generateOrderRef() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `YALI-${ymd}-${rand}`;
}

function formatPublicOrder(row, items) {
  return {
    order_ref: row.order_ref,
    customer_name: row.customer_name,
    phone: row.phone,
    address: row.address,
    pincode: row.pincode,
    items: items ?? safeJsonParse(row.items_json, []),
    subtotal: row.subtotal,
    discount: row.discount,
    shipping_fee: row.shipping_fee,
    total: row.total,
    payment_method: row.payment_method,
    payment_status: row.payment_status,
    order_status: row.order_status,
    created_at: row.created_at
  };
}

function createApp(options = {}) {
  const db = options.db || initDatabase(options.dbPath);
  const cloudinaryService = options.cloudinaryService || createCloudinaryService({
    cloudName: options.cloudinaryCloudName,
    apiKey: options.cloudinaryApiKey,
    apiSecret: options.cloudinaryApiSecret,
    mockClient: options.mockCloudinary
  });
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || "yali-dev-session-secret-change-me";
  const standardShippingFee = Number(options.standardShippingFee ?? process.env.STANDARD_SHIPPING_FEE ?? 40);
  const freeShippingThreshold = Number(options.freeShippingThreshold ?? process.env.FREE_SHIPPING_THRESHOLD ?? 449);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 12 }
  });

  function runUpload(middleware) {
    return (req, res, next) => {
      middleware(req, res, err => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({ error: "Image exceeds the 5 MB maximum size limit." });
          }
          return res.status(400).json({ error: err.message || "Invalid file upload." });
        }
        return res.status(400).json({ error: err.message || "Upload failed." });
      });
    };
  }

  const app = express();
  app.locals.db = db;
  app.set("trust proxy", 1);

  app.use(express.json({ limit: "1mb" }));

  app.get("/healthz", (req, res) => {
    res.json({ ok: true, uptime: Math.round(process.uptime()) });
  });

  // Serve only safe public storefront, admin, and asset files (never expose data/, .env, or server code)
  app.use("/assets", express.static(path.join(__dirname, "assets")));
  const staticWhitelist = new Set(["/", "/index.html", "/styles.css", "/script.js", "/admin", "/admin.html", "/admin.css", "/admin.js"]);
  app.get(Array.from(staticWhitelist), (req, res, next) => {
    const map = {
      "/": "index.html",
      "/index.html": "index.html",
      "/styles.css": "styles.css",
      "/script.js": "script.js",
      "/admin": "admin.html",
      "/admin.html": "admin.html",
      "/admin.css": "admin.css",
      "/admin.js": "admin.js"
    };
    const target = map[req.path];
    if (!target) return next();
    const full = path.join(__dirname, target);
    if (!fs.existsSync(full)) return res.status(404).send("Not found");
    res.sendFile(full);
  });

  function requireAdmin(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const session = verifySession(cookies[COOKIE_NAME], sessionSecret);
    if (!session) {
      return res.status(401).json({ error: "Admin authentication required." });
    }
    req.admin = session;
    next();
  }

  // ---------------- PUBLIC CATALOG ----------------
  app.get("/api/catalog", (req, res) => {
    const bookRows = db.prepare("SELECT * FROM books WHERE active = 1 ORDER BY sort_order ASC, id ASC").all();
    const books = bookRows.map(formatBookRow);
    const booksById = new Map(books.map(b => [b.id, b]));
    const bundleRows = db.prepare("SELECT * FROM bundles WHERE active = 1").all();
    const bundles = bundleRows
      .map(r => formatBundleRow(r, booksById))
      .filter(b => b.book_ids.length > 0 && b.book_ids.every(id => booksById.has(id)));

    res.json({
      books,
      bundles,
      shipping: {
        standardFee: standardShippingFee,
        freeThreshold: freeShippingThreshold
      }
    });
  });

  // ---------------- ORDER CREATION ----------------
  app.post("/api/orders", (req, res) => {
    const body = req.body || {};
    const customerName = String(body.customer_name || "").trim();
    const phone = String(body.phone || "").replace(/\D/g, "");
    const email = String(body.email || "").trim();
    const address = String(body.address || "").trim();
    const pincode = String(body.pincode || "").trim();
    const paymentMethod = String(body.payment_method || "WHATSAPP").toUpperCase();
    const idempotencyKey = body.idempotency_key ? String(body.idempotency_key).trim().slice(0, 120) : null;
    const rawItems = Array.isArray(body.items) ? body.items : [];

    if (idempotencyKey) {
      const existing = db.prepare("SELECT * FROM orders WHERE idempotency_key = ?").get(idempotencyKey);
      if (existing) {
        return res.status(200).json({ order: formatPublicOrder(existing), duplicate: true });
      }
    }

    if (!customerName) return res.status(400).json({ error: "Customer name is required." });
    if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error: "Valid 10-digit mobile number is required." });
    if (!address) return res.status(400).json({ error: "Delivery address is required." });
    if (!/^\d{6}$/.test(pincode)) return res.status(400).json({ error: "Valid 6-digit PIN code is required." });
    if (paymentMethod !== "WHATSAPP") {
      return res.status(400).json({ error: "Orders are processed via WhatsApp confirmation only. COD and online payment options are disabled." });
    }
    if (rawItems.length === 0) return res.status(400).json({ error: "Cart cannot be empty." });

    const activeBooks = db.prepare("SELECT * FROM books WHERE active = 1").all().map(formatBookRow);
    const booksById = new Map(activeBooks.map(b => [b.id, b]));
    const activeBundles = db.prepare("SELECT * FROM bundles WHERE active = 1").all();
    const bundlesById = new Map(activeBundles.map(r => [r.id, formatBundleRow(r, booksById)]));

    const bookCounts = new Map();
    const lineItems = [];
    let regularSubtotal = 0;
    let explicitBundleDiscount = 0;

    for (const entry of rawItems) {
      const qty = Math.floor(Number(entry.qty));
      if (!Number.isFinite(qty) || qty <= 0 || qty > 50) {
        return res.status(400).json({ error: "Invalid item quantity." });
      }
      if (entry.type === "bundle") {
        const bundle = bundlesById.get(entry.id);
        if (!bundle) return res.status(400).json({ error: `Bundle ${entry.id} is unavailable.` });
        for (const bId of bundle.book_ids) {
          const b = booksById.get(bId);
          if (!b || b.coming_soon) return res.status(400).json({ error: `Bundle book ${bId} is unavailable.` });
          bookCounts.set(bId, (bookCounts.get(bId) || 0) + qty);
        }
        regularSubtotal += bundle.regular_price * qty;
        explicitBundleDiscount += bundle.savings * qty;
        lineItems.push({
          type: "bundle",
          id: bundle.id,
          title_ta: bundle.title_ta,
          title_en: bundle.title_en,
          unit_price: bundle.bundle_price,
          qty
        });
      } else {
        const book = booksById.get(entry.id);
        if (!book) return res.status(400).json({ error: `Book ${entry.id} is unavailable.` });
        if (book.coming_soon) {
          return res.status(400).json({ error: `${book.title_ta} (${book.title_en}) is coming soon and not yet available for order.` });
        }
        bookCounts.set(book.id, (bookCounts.get(book.id) || 0) + qty);
        regularSubtotal += book.price * qty;
        lineItems.push({
          type: "book",
          id: book.id,
          title_ta: book.title_ta,
          title_en: book.title_en,
          unit_price: book.price,
          qty
        });
      }
    }

    // Automatically apply Complete Set bundle savings if individual copies form any active bundle set
    let autoSetDiscount = 0;
    const individualBookCounts = new Map();
    for (const item of lineItems) {
      if (item.type === "book") {
        individualBookCounts.set(item.id, (individualBookCounts.get(item.id) || 0) + item.qty);
      }
    }
    const primaryBundle = bundlesById.get("yali-collection") || Array.from(bundlesById.values())[0];
    if (primaryBundle && primaryBundle.book_ids.length > 0 && primaryBundle.savings > 0) {
      const completeIndividualSets = Math.min(
        ...primaryBundle.book_ids.map(id => individualBookCounts.get(id) || 0)
      );
      if (completeIndividualSets > 0) {
        autoSetDiscount = completeIndividualSets * primaryBundle.savings;
      }
    }

    const totalDiscount = explicitBundleDiscount + autoSetDiscount;
    const discountedSubtotal = Math.max(0, regularSubtotal - totalDiscount);
    const shippingFee = discountedSubtotal >= freeShippingThreshold ? 0 : standardShippingFee;
    const total = discountedSubtotal + shippingFee;

    // Verify stock availability before transaction
    for (const [bId, reqQty] of bookCounts.entries()) {
      const b = booksById.get(bId);
      if (b.stock < reqQty) {
        return res.status(400).json({
          error: b.stock === 0
            ? `${b.title_ta} (${b.title_en}) is currently out of stock.`
            : `Only ${b.stock} copy/copies left of ${b.title_ta} (${b.title_en}).`
        });
      }
    }

    const orderRef = generateOrderRef();
    const initialPaymentStatus = "AWAITING_CONFIRMATION";

    try {
      db.exec("BEGIN IMMEDIATE");
      if (idempotencyKey) {
        const existingInTx = db.prepare("SELECT * FROM orders WHERE idempotency_key = ?").get(idempotencyKey);
        if (existingInTx) {
          db.exec("COMMIT");
          return res.status(200).json({ order: formatPublicOrder(existingInTx), duplicate: true });
        }
      }

      const decStmt = db.prepare("UPDATE books SET stock = stock - ? WHERE id = ? AND stock >= ?");
      for (const [bId, reqQty] of bookCounts.entries()) {
        const info = decStmt.run(reqQty, bId, reqQty);
        if (info.changes !== 1) {
          throw new Error(`Insufficient stock for ${bId}`);
        }
      }

      const insertOrder = db.prepare(`
        INSERT INTO orders (
          order_ref, customer_name, phone, email, address, pincode,
          items_json, subtotal, discount, shipping_fee, total,
          payment_method, payment_status, order_status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?)
      `);
      const result = insertOrder.run(
        orderRef, customerName, phone, email, address, pincode,
        JSON.stringify(lineItems), regularSubtotal, totalDiscount, shippingFee, total,
        "WHATSAPP", initialPaymentStatus, idempotencyKey
      );
      const orderId = Number(result.lastInsertRowid);
      const eventNote = "Order request saved; awaiting WhatsApp confirmation.";
      db.prepare("INSERT INTO order_events (order_id, status, note) VALUES (?, 'PLACED', ?)").run(orderId, eventNote);
      db.exec("COMMIT");

      const created = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      res.status(201).json({
        order: formatPublicOrder(created, lineItems)
      });
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      res.status(400).json({ error: err.message || "Could not create order." });
    }
  });

  // ---------------- CUSTOMER ORDER TRACKING ----------------
  app.get("/api/orders/track", (req, res) => {
    const ref = String(req.query.ref || "").trim().toUpperCase();
    const phoneDigits = String(req.query.phone || "").replace(/\D/g, "");
    if (!ref || phoneDigits.length < 4) {
      return res.status(400).json({ error: "Provide both your Order Reference and phone number (or last 4 digits)." });
    }

    const order = db.prepare("SELECT * FROM orders WHERE UPPER(order_ref) = ?").get(ref);
    if (!order || !order.phone.endsWith(phoneDigits.slice(-4))) {
      return res.status(404).json({ error: "No matching order found. Check your order reference and mobile number." });
    }

    const events = db.prepare("SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC").all(order.id);
    res.json({
      order: {
        order_ref: order.order_ref,
        customer_name: order.customer_name,
        address: order.address,
        pincode: order.pincode,
        items: safeJsonParse(order.items_json, []),
        subtotal: order.subtotal,
        discount: order.discount,
        shipping_fee: order.shipping_fee,
        total: order.total,
        payment_method: order.payment_method,
        payment_status: order.payment_status,
        order_status: order.order_status,
        courier_name: order.courier_name,
        tracking_number: order.tracking_number,
        created_at: order.created_at,
        updated_at: order.updated_at,
        events
      }
    });
  });

  // ---------------- CUSTOMER INQUIRY ----------------
  app.post("/api/inquiries", (req, res) => {
    const name = String(req.body?.name || "").trim();
    const email = String(req.body?.email || "").trim();
    const phone = String(req.body?.phone || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!name || !email || !message) {
      return res.status(400).json({ error: "Name, email, and message are required." });
    }
    const info = db.prepare("INSERT INTO inquiries (name, email, phone, message) VALUES (?, ?, ?, ?)")
      .run(name, email, phone, message);
    res.status(201).json({ id: Number(info.lastInsertRowid), status: "NEW" });
  });

  // ---------------- ADMIN AUTH ----------------
  app.post("/api/admin/login", (req, res) => {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const user = db.prepare("SELECT * FROM admin_users WHERE username = ?").get(username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid username or password." });
    }
    const token = signSession({ sub: user.username, exp: Date.now() + 12 * 3600 * 1000 }, sessionSecret);
    const secureFlag = req.secure ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${12 * 3600}${secureFlag}`);
    res.json({ username: user.username });
  });

  app.post("/api/admin/logout", (req, res) => {
    const secureFlag = req.secure ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`);
    res.json({ ok: true });
  });

  app.get("/api/admin/me", requireAdmin, (req, res) => {
    res.json({ username: req.admin.sub });
  });

  // ---------------- ADMIN DASHBOARD & MUTATIONS ----------------
  app.get("/api/admin/dashboard", requireAdmin, (req, res) => {
    const orders = db.prepare("SELECT * FROM orders ORDER BY id DESC").all().map(o => ({
      ...o,
      items: safeJsonParse(o.items_json, []),
      events: db.prepare("SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC").all(o.id)
    }));
    const books = db.prepare("SELECT * FROM books ORDER BY sort_order ASC, id ASC").all().map(formatBookRow);
    const inquiries = db.prepare("SELECT * FROM inquiries ORDER BY id DESC").all();

    const stats = {
      totalOrders: orders.length,
      pendingOrders: orders.filter(o => ["PLACED", "CONFIRMED", "PACKED"].includes(o.order_status)).length,
      grossRevenue: orders.filter(o => o.order_status !== "CANCELLED").reduce((s, o) => s + o.total, 0),
      paidRevenue: orders.filter(o => o.payment_status === "PAID").reduce((s, o) => s + o.total, 0),
      lowStockCount: books.filter(b => b.stock <= 5).length,
      newInquiries: inquiries.filter(i => i.status === "NEW").length
    };

    res.json({ stats, orders, books, inquiries, cloudinaryConfigured: cloudinaryService.isConfigured() });
  });

  app.patch("/api/admin/orders/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    if (!existing) return res.status(404).json({ error: "Order not found." });

    const nextOrderStatus = req.body?.order_status ? String(req.body.order_status).toUpperCase() : existing.order_status;
    const nextPaymentStatus = req.body?.payment_status ? String(req.body.payment_status).toUpperCase() : existing.payment_status;
    const courierName = req.body?.courier_name !== undefined ? String(req.body.courier_name).trim() : existing.courier_name;
    const trackingNumber = req.body?.tracking_number !== undefined ? String(req.body.tracking_number).trim() : existing.tracking_number;
    const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : existing.notes;
    const eventNote = req.body?.event_note ? String(req.body.event_note).trim() : "";

    if (!VALID_ORDER_STATUSES.includes(nextOrderStatus)) {
      return res.status(400).json({ error: "Invalid order status." });
    }
    if (!VALID_PAYMENT_STATUSES.includes(nextPaymentStatus)) {
      return res.status(400).json({ error: "Invalid payment status." });
    }

    try {
      db.exec("BEGIN IMMEDIATE");
      // Restore stock if transitioning into CANCELLED from a non-cancelled state
      if (nextOrderStatus === "CANCELLED" && existing.order_status !== "CANCELLED") {
        const items = safeJsonParse(existing.items_json, []);
        const bundles = db.prepare("SELECT id, book_ids_json FROM bundles").all();
        const bundleMap = new Map(bundles.map(b => [b.id, safeJsonParse(b.book_ids_json, [])]));
        const restock = db.prepare("UPDATE books SET stock = stock + ? WHERE id = ?");
        for (const item of items) {
          if (item.type === "bundle") {
            for (const bId of (bundleMap.get(item.id) || [])) {
              restock.run(item.qty, bId);
            }
          } else {
            restock.run(item.qty, item.id);
          }
        }
      }

      db.prepare(`
        UPDATE orders
        SET order_status = ?, payment_status = ?, courier_name = ?, tracking_number = ?, notes = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(nextOrderStatus, nextPaymentStatus, courierName, trackingNumber, notes, id);

      if (nextOrderStatus !== existing.order_status || eventNote || (trackingNumber && trackingNumber !== existing.tracking_number)) {
        const autoNote = eventNote || (trackingNumber && trackingNumber !== existing.tracking_number
          ? `Updated to ${nextOrderStatus}${courierName ? ` via ${courierName}` : ""} (Tracking: ${trackingNumber}).`
          : `Status updated to ${nextOrderStatus}.`);
        db.prepare("INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)").run(id, nextOrderStatus, autoNote);
      }

      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      return res.status(500).json({ error: err.message });
    }

    const updated = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    res.json({
      order: {
        ...updated,
        items: safeJsonParse(updated.items_json, []),
        events: db.prepare("SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC").all(id)
      }
    });
  });

  app.post("/api/admin/books", requireAdmin, (req, res) => {
    const b = req.body || {};
    const id = String(b.id || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
    const titleTa = String(b.title_ta || "").trim();
    const titleEn = String(b.title_en || "").trim();
    const tag = String(b.tag || "NEW RELEASE").trim();
    const price = Math.round(Number(b.price));
    const stock = Math.max(0, Math.round(Number(b.stock ?? 20)));
    const isbn = String(b.isbn || "To be announced").trim();
    const coverUrl = String(b.cover_url || "assets/book-1-yaliyin-yugam.png").trim();
    const descEn = String(b.description_en || "").trim();
    const descTa = String(b.description_ta || "").trim();

    if (!id || !titleTa || !titleEn || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "Book ID, Tamil title, English title, and positive price are required." });
    }

    try {
      db.prepare(`
        INSERT INTO books (id, title_ta, title_en, tag, price, format, genre, language, isbn, cover_url, description_en, description_ta, sample_pages_json, stock, active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 1, 99)
      `).run(id, titleTa, titleEn, tag, price, b.format || "Mono", b.genre || "Fiction", b.language || "Tamil", isbn, coverUrl, descEn, descTa, stock);
      const created = db.prepare("SELECT * FROM books WHERE id = ?").get(id);
      res.status(201).json({ book: formatBookRow(created) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch("/api/admin/books/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Book not found." });

    const b = req.body || {};
    const price = b.price !== undefined ? Math.round(Number(b.price)) : existing.price;
    const stock = b.stock !== undefined ? Math.round(Number(b.stock)) : existing.stock;
    if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: "Price must be positive." });
    if (!Number.isFinite(stock) || stock < 0) return res.status(400).json({ error: "Stock cannot be negative." });

    const active = b.active !== undefined ? (b.active ? 1 : 0) : existing.active;
    db.prepare(`
      UPDATE books
      SET title_ta = ?, title_en = ?, tag = ?, price = ?, isbn = ?, stock = ?, active = ?, description_en = ?, description_ta = ?
      WHERE id = ?
    `).run(
      b.title_ta !== undefined ? String(b.title_ta).trim() : existing.title_ta,
      b.title_en !== undefined ? String(b.title_en).trim() : existing.title_en,
      b.tag !== undefined ? String(b.tag).trim() : existing.tag,
      price,
      b.isbn !== undefined ? String(b.isbn).trim() : existing.isbn,
      stock,
      active,
      b.description_en !== undefined ? String(b.description_en).trim() : existing.description_en,
      b.description_ta !== undefined ? String(b.description_ta).trim() : existing.description_ta,
      existing.id
    );

    const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(existing.id);
    res.json({ book: formatBookRow(updated) });
  });

  app.delete("/api/admin/books/:id", requireAdmin, async (req, res) => {
    const existing = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Book not found." });

    const info = db.prepare("DELETE FROM books WHERE id = ?").run(req.params.id);
    if (info.changes === 0) return res.status(404).json({ error: "Book not found." });

    if (existing.cover_public_id) {
      await cloudinaryService.destroyImage(existing.cover_public_id);
    }
    for (const s of safeJsonParse(existing.sample_pages_json, [])) {
      if (s?.public_id) await cloudinaryService.destroyImage(s.public_id);
    }
    res.json({ deleted: true, id: req.params.id });
  });

  // ---------------- ADMIN BOOK IMAGE MANAGEMENT (CLOUDINARY) ----------------
  app.post("/api/admin/books/:id/cover", requireAdmin, runUpload(upload.single("cover")), async (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    try {
      validateImageFile(req.file);
      if (!cloudinaryService.isConfigured()) {
        return res.status(503).json({
          error: "Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."
        });
      }
      const uploaded = await cloudinaryService.uploadBuffer(req.file.buffer, {
        folder: `yali-comics/covers/${book.id}`
      });
      if (book.cover_public_id) {
        await cloudinaryService.destroyImage(book.cover_public_id);
      }
      db.prepare("UPDATE books SET cover_url = ?, cover_public_id = ? WHERE id = ?")
        .run(uploaded.url, uploaded.public_id, book.id);

      const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
      res.json({ book: formatBookRow(updated) });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message || "Could not upload cover image." });
    }
  });

  app.delete("/api/admin/books/:id/cover", requireAdmin, async (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    if (book.cover_public_id) {
      await cloudinaryService.destroyImage(book.cover_public_id);
    }
    db.prepare("UPDATE books SET cover_url = '', cover_public_id = '' WHERE id = ?").run(book.id);
    const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
    res.json({ book: formatBookRow(updated) });
  });

  app.post("/api/admin/books/:id/samples", requireAdmin, runUpload(upload.array("samples", 12)), async (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ error: "Select at least one image to upload." });
    }

    try {
      for (const f of files) validateImageFile(f);
      if (!cloudinaryService.isConfigured()) {
        return res.status(503).json({
          error: "Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."
        });
      }

      const currentSamples = safeJsonParse(book.sample_pages_json, []);
      const uploadedSamples = [];
      for (let i = 0; i < files.length; i++) {
        const up = await cloudinaryService.uploadBuffer(files[i].buffer, {
          folder: `yali-comics/samples/${book.id}`
        });
        const pageNum = currentSamples.length + i + 1;
        uploadedSamples.push({
          img: up.url,
          public_id: up.public_id,
          title_en: `Sample Page ${pageNum}`,
          title_ta: `மாதிரிப் பக்கம் ${pageNum}`,
          caption_en: `${book.title_en} — interior preview page ${pageNum}.`,
          caption_ta: `${book.title_ta} — மாதிரிப் பக்கம் ${pageNum}.`
        });
      }

      const nextSamples = [...currentSamples, ...uploadedSamples];
      db.prepare("UPDATE books SET sample_pages_json = ? WHERE id = ?")
        .run(JSON.stringify(nextSamples), book.id);

      const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
      res.status(201).json({ book: formatBookRow(updated) });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message || "Could not upload sample pages." });
    }
  });

  app.patch("/api/admin/books/:id/samples/reorder", requireAdmin, (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    const currentSamples = safeJsonParse(book.sample_pages_json, []);
    const order = req.body?.order;
    if (!Array.isArray(order) || order.length !== currentSamples.length) {
      return res.status(400).json({ error: "Invalid sample page order list." });
    }
    const seen = new Set();
    for (const idx of order) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= currentSamples.length || seen.has(idx)) {
        return res.status(400).json({ error: "Order must be a valid permutation of existing sample page indices." });
      }
      seen.add(idx);
    }

    const reordered = order.map(idx => currentSamples[idx]);
    db.prepare("UPDATE books SET sample_pages_json = ? WHERE id = ?")
      .run(JSON.stringify(reordered), book.id);
    const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
    res.json({ book: formatBookRow(updated) });
  });

  app.put("/api/admin/books/:id/samples/:index", requireAdmin, runUpload(upload.single("sample")), async (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    const currentSamples = safeJsonParse(book.sample_pages_json, []);
    const idx = Number(req.params.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= currentSamples.length) {
      return res.status(400).json({ error: "Invalid sample page index." });
    }

    try {
      validateImageFile(req.file);
      if (!cloudinaryService.isConfigured()) {
        return res.status(503).json({
          error: "Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."
        });
      }

      const uploaded = await cloudinaryService.uploadBuffer(req.file.buffer, {
        folder: `yali-comics/samples/${book.id}`
      });
      const oldSample = currentSamples[idx];
      if (oldSample?.public_id) {
        await cloudinaryService.destroyImage(oldSample.public_id);
      }

      currentSamples[idx] = {
        ...oldSample,
        img: uploaded.url,
        public_id: uploaded.public_id
      };
      db.prepare("UPDATE books SET sample_pages_json = ? WHERE id = ?")
        .run(JSON.stringify(currentSamples), book.id);

      const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
      res.json({ book: formatBookRow(updated) });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message || "Could not replace sample page." });
    }
  });

  app.delete("/api/admin/books/:id/samples/:index", requireAdmin, async (req, res) => {
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(req.params.id);
    if (!book) return res.status(404).json({ error: "Book not found." });

    const currentSamples = safeJsonParse(book.sample_pages_json, []);
    const idx = Number(req.params.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= currentSamples.length) {
      return res.status(400).json({ error: "Invalid sample page index." });
    }

    const [removed] = currentSamples.splice(idx, 1);
    if (removed?.public_id) {
      await cloudinaryService.destroyImage(removed.public_id);
    }

    db.prepare("UPDATE books SET sample_pages_json = ? WHERE id = ?")
      .run(JSON.stringify(currentSamples), book.id);

    const updated = db.prepare("SELECT * FROM books WHERE id = ?").get(book.id);
    res.json({ book: formatBookRow(updated) });
  });

  app.patch("/api/admin/inquiries/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body?.status || "REPLIED").toUpperCase();
    if (!["NEW", "REPLIED"].includes(status)) return res.status(400).json({ error: "Invalid status." });
    const info = db.prepare("UPDATE inquiries SET status = ? WHERE id = ?").run(status, id);
    if (info.changes === 0) return res.status(404).json({ error: "Inquiry not found." });
    res.json({ id, status });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8080);
  const app = createApp();
  app.listen(port, "0.0.0.0", () => {
    console.log(`YALI Physical Comic Store server listening on http://0.0.0.0:${port}`);
    console.log(`Seller Admin Dashboard: /admin`);
  });
}

module.exports = { createApp };
