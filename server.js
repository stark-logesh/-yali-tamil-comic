const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const multer = require("multer");
const { initDatabase, verifyPassword } = require("./db");
const { MAX_IMAGE_BYTES, validateImageFile, createCloudinaryService } = require("./cloudinaryUpload");

const DEFAULT_ENV_PATH = path.join(__dirname, ".env");

function loadLocalEnv(envPath = DEFAULT_ENV_PATH) {
  if (!envPath || !fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = normalized.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = normalized.slice(0, eqIdx).trim();
    if (!key) continue;
    let val = normalized.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined || String(process.env[key]).trim() === "") {
      process.env[key] = val;
    }
  }
}

loadLocalEnv();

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

function createApp(options = {}) {
  const envPath = options.envPath !== undefined ? options.envPath : DEFAULT_ENV_PATH;
  const hasExplicitCloudinaryOptions =
    options.cloudinaryCloudName !== undefined ||
    options.cloudinaryApiKey !== undefined ||
    options.cloudinaryApiSecret !== undefined;
  if (!hasExplicitCloudinaryOptions) {
    loadLocalEnv(envPath);
  }

  const db = options.db || initDatabase(options.dbPath);
  const cloudinaryService = options.cloudinaryService || createCloudinaryService({
    cloudName: options.cloudinaryCloudName,
    apiKey: options.cloudinaryApiKey,
    apiSecret: options.cloudinaryApiSecret,
    mockClient: options.mockCloudinary
  });

  function isCloudinaryConfigured() {
    if (!cloudinaryService.isConfigured() && !hasExplicitCloudinaryOptions && !options.cloudinaryService) {
      loadLocalEnv(envPath);
    }
    const ok = cloudinaryService.isConfigured();
    if (ok && typeof cloudinaryService.ensureConfigured === "function") {
      cloudinaryService.ensureConfigured();
    }
    return ok;
  }
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || "yali-dev-session-secret-change-me";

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

    res.json({ books, bundles });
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

  // ---------------- ADMIN DASHBOARD & BOOK MANAGEMENT ----------------
  app.get("/api/admin/dashboard", requireAdmin, (req, res) => {
    const books = db.prepare("SELECT * FROM books ORDER BY sort_order ASC, id ASC").all().map(formatBookRow);
    const inquiries = db.prepare("SELECT * FROM inquiries ORDER BY id DESC").all();

    const stats = {
      totalBooks: books.length,
      availableBooks: books.filter(b => !b.coming_soon && b.stock > 0).length,
      lowStockCount: books.filter(b => !b.coming_soon && b.stock <= 5).length,
      totalStockUnits: books.reduce((s, b) => s + b.stock, 0),
      totalInquiries: inquiries.length,
      newInquiries: inquiries.filter(i => i.status === "NEW").length
    };

    res.json({ stats, books, inquiries, cloudinaryConfigured: isCloudinaryConfigured() });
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
    const coverUrl = String(b.cover_url || "assets/cover-yali-yugam.png").trim();
    const descEn = String(b.description_en || "").trim();
    const descTa = String(b.description_ta || "").trim();

    if (!id || !titleTa || !titleEn || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "Book ID, Tamil title, English title, and positive price are required." });
    }

    try {
      db.prepare(`
        INSERT INTO books (id, title_ta, title_en, tag, price, format, genre, language, isbn, cover_url, description_en, description_ta, sample_pages_json, stock, active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 1, 99)
      `).run(id, titleTa, titleEn, tag, price, b.format || "Paperback · Mono", b.genre || "Fiction", b.language || "Tamil", isbn, coverUrl, descEn, descTa, stock);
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
      if (!isCloudinaryConfigured()) {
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
      if (!isCloudinaryConfigured()) {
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
      if (!isCloudinaryConfigured()) {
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
