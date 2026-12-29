const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, expectedHex] = String(stored || "").split(":");
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function initDatabase(dbPath = process.env.DB_PATH || path.join(__dirname, "data", "yali.db")) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title_ta TEXT NOT NULL,
      title_en TEXT NOT NULL,
      tag TEXT NOT NULL,
      price INTEGER NOT NULL CHECK(price > 0),
      original_price INTEGER NOT NULL DEFAULT 0,
      offer_badge TEXT NOT NULL DEFAULT '',
      pages INTEGER NOT NULL DEFAULT 0,
      coming_soon INTEGER NOT NULL DEFAULT 0,
      format TEXT NOT NULL DEFAULT 'Paperback · Mono',
      genre TEXT NOT NULL DEFAULT 'Fiction',
      language TEXT NOT NULL DEFAULT 'Tamil',
      isbn TEXT NOT NULL DEFAULT 'To be announced',
      cover_url TEXT NOT NULL,
      cover_public_id TEXT NOT NULL DEFAULT '',
      description_en TEXT NOT NULL DEFAULT '',
      description_ta TEXT NOT NULL DEFAULT '',
      sample_pages_json TEXT NOT NULL DEFAULT '[]',
      stock INTEGER NOT NULL DEFAULT 25 CHECK(stock >= 0),
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bundles (
      id TEXT PRIMARY KEY,
      title_ta TEXT NOT NULL,
      title_en TEXT NOT NULL,
      badge TEXT NOT NULL,
      description_en TEXT NOT NULL,
      description_ta TEXT NOT NULL,
      book_ids_json TEXT NOT NULL,
      bundle_price INTEGER NOT NULL CHECK(bundle_price > 0),
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_ref TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL,
      pincode TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      discount INTEGER NOT NULL DEFAULT 0,
      shipping_fee INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL,
      payment_method TEXT NOT NULL CHECK(payment_method IN ('WHATSAPP', 'COD', 'WHATSAPP_UPI', 'RAZORPAY')),
      payment_status TEXT NOT NULL DEFAULT 'AWAITING_CONFIRMATION',
      razorpay_order_id TEXT DEFAULT '',
      razorpay_payment_id TEXT DEFAULT '',
      order_status TEXT NOT NULL DEFAULT 'PLACED',
      courier_name TEXT NOT NULL DEFAULT '',
      tracking_number TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NEW',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  migrateOrdersPaymentMethods(db);
  ensureColumns(db);
  seedInitialData(db);
  return db;
}

function ensureColumns(db) {
  const orderCols = db.prepare("PRAGMA table_info(orders)").all().map(c => c.name);
  if (!orderCols.includes("idempotency_key")) {
    db.exec("ALTER TABLE orders ADD COLUMN idempotency_key TEXT");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL");

  const bookCols = db.prepare("PRAGMA table_info(books)").all().map(c => c.name);
  if (!bookCols.includes("original_price")) db.exec("ALTER TABLE books ADD COLUMN original_price INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("offer_badge")) db.exec("ALTER TABLE books ADD COLUMN offer_badge TEXT NOT NULL DEFAULT ''");
  if (!bookCols.includes("pages")) db.exec("ALTER TABLE books ADD COLUMN pages INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("coming_soon")) db.exec("ALTER TABLE books ADD COLUMN coming_soon INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("cover_public_id")) db.exec("ALTER TABLE books ADD COLUMN cover_public_id TEXT NOT NULL DEFAULT ''");
}

function migrateOrdersPaymentMethods(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get();
  if (!row || !row.sql || row.sql.includes("'WHATSAPP'")) return;

  db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;");
  try {
    db.exec(`
      CREATE TABLE orders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_ref TEXT UNIQUE NOT NULL,
        customer_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL,
        pincode TEXT NOT NULL,
        items_json TEXT NOT NULL,
        subtotal INTEGER NOT NULL,
        discount INTEGER NOT NULL DEFAULT 0,
        shipping_fee INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL,
        payment_method TEXT NOT NULL CHECK(payment_method IN ('WHATSAPP', 'COD', 'WHATSAPP_UPI', 'RAZORPAY')),
        payment_status TEXT NOT NULL DEFAULT 'AWAITING_CONFIRMATION',
        razorpay_order_id TEXT DEFAULT '',
        razorpay_payment_id TEXT DEFAULT '',
        order_status TEXT NOT NULL DEFAULT 'PLACED',
        courier_name TEXT NOT NULL DEFAULT '',
        tracking_number TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO orders_new (
        id, order_ref, customer_name, phone, email, address, pincode,
        items_json, subtotal, discount, shipping_fee, total,
        payment_method, payment_status, razorpay_order_id, razorpay_payment_id,
        order_status, courier_name, tracking_number, notes, created_at, updated_at
      )
      SELECT
        id, order_ref, customer_name, phone, email, address, pincode,
        items_json, subtotal, discount, shipping_fee, total,
        payment_method, payment_status, razorpay_order_id, razorpay_payment_id,
        order_status, courier_name, tracking_number, notes, created_at, updated_at
      FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_new RENAME TO orders;
      COMMIT;
    `);
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw err;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function seedInitialData(db) {
  const CATALOG_VERSION = "yali-tamil-comic-v2";
  const currentVer = db.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").get()?.value;

  if (currentVer !== CATALOG_VERSION) {
    const upsertBook = db.prepare(`
      INSERT INTO books (
        id, title_ta, title_en, tag, price, original_price, offer_badge, pages, coming_soon,
        format, genre, language, isbn, cover_url, description_en, description_ta,
        sample_pages_json, stock, active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        title_ta = excluded.title_ta,
        title_en = excluded.title_en,
        tag = excluded.tag,
        price = excluded.price,
        original_price = excluded.original_price,
        offer_badge = excluded.offer_badge,
        pages = excluded.pages,
        coming_soon = excluded.coming_soon,
        format = excluded.format,
        genre = excluded.genre,
        language = excluded.language,
        isbn = excluded.isbn,
        cover_url = excluded.cover_url,
        description_en = excluded.description_en,
        description_ta = excluded.description_ta,
        sample_pages_json = excluded.sample_pages_json,
        sort_order = excluded.sort_order
    `);

    const seedBooks = [
      {
        id: "yali-01",
        title_ta: "யாளியின் யுகம்",
        title_en: "THE AGE OF THE YALI",
        tag: "BOOK 01 · TAMIL",
        price: 149,
        original_price: 0,
        offer_badge: "",
        pages: 71,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Fantasy Adventure",
        language: "Tamil",
        isbn: "978-93-5937-636-3",
        cover: "assets/cover-yali-yugam.png",
        desc_en: "A fantasy world of Yalis, ancient kingdoms and adventure in this Tamil comic book. Filled with imagination, ancient mysteries, and unexpected challenges.",
        desc_ta: "பண்டைய ராஜ்ஜியங்கள், மாய யாளிகள் மற்றும் எதிர்பாராத சவால்கள் நிறைந்த தமிழ் கற்பனை சாகச காமிக்ஸ்.",
        samples: [
          { img: "assets/cover-yali-yugam.png", title_en: "Cover · The Age of the Yali", title_ta: "அட்டைப்படம் · யாளியின் யுகம்", caption_en: "Two young heroes stand before the winged guardian Yali at the temple ruins.", caption_ta: "பழமையான ஆலய இடிபாடுகளில் சிறகுடைய யாளியின் முன் நிற்கும் இளம் நாயகர்கள்." },
          { img: "assets/sample-yugam-1.png", title_en: "Sample Page 1 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 1 · கதைப் பகுதி", caption_en: "Inside page from யாளியின் யுகம் — black & white mono comic panel artwork.", caption_ta: "யாளியின் யுகம் நூலின் உள்ளே இடம்பெற்றுள்ள கறுப்பு-வெள்ளை காமிக்ஸ் பக்கம்." },
          { img: "assets/sample-yugam-2.png", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Illustrated dialogue and action panels from யாளியின் யுகம்.", caption_ta: "யாளியின் யுகம் நூலின் உரையாடல் மற்றும் சாகசக் காட்சிகள்." }
        ],
        stock: 30,
        sort: 1
      },
      {
        id: "yali-02",
        title_ta: "யாளியின் போர்",
        title_en: "THE WAR OF THE YALI",
        tag: "BOOK 02 · TAMIL",
        price: 169,
        original_price: 0,
        offer_badge: "",
        pages: 95,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Fantasy Adventure",
        language: "Tamil",
        isbn: "978-93-344-8276-8",
        cover: "assets/cover-yali-por.png",
        desc_en: "Enter the world of Yalis, kingdoms and warriors. Continues the fantasy adventure with battles, courage, friendship, and high-stakes conflict.",
        desc_ta: "போர்கள், வீரம், நட்பு மற்றும் சவால்கள் நிறைந்த யாளி உலகின் விறுவிறுப்பான இரண்டாம் பாகம்.",
        samples: [
          { img: "assets/cover-yali-por.png", title_en: "Cover · The War of the Yali", title_ta: "அட்டைப்படம் · யாளியின் போர்", caption_en: "Armed with a silambam staff, the hero confronts a towering hooded adversary.", caption_ta: "சிலம்புக் கோலுடன் மர்ம உருவத்தை எதிர்கொள்ளும் வீரன்." },
          { img: "assets/sample-por-1.png", title_en: "Sample Page 1 · About the Yali", title_ta: "மாதிரிப் பக்கம் 1 · யாளி அறிமுகம்", caption_en: "Temple sculpture lore and mythological introduction from யாளியின் போர்.", caption_ta: "பழமையான தமிழ் சிற்பங்கள் மற்றும் யாளி பற்றிய அறிமுகப் பக்கம்." },
          { img: "assets/sample-por-2.png", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Action and storytelling panels inside யாளியின் போர்.", caption_ta: "யாளியின் போர் நூலின் கதைப் பக்கம்." },
          { img: "assets/sample-por-3.png", title_en: "Sample Page 3 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 3 · கதைப் பகுதி", caption_en: "Warrior scenes and world-building inside யாளியின் போர்.", caption_ta: "யாளியின் போர் நூலின் சாகசக் காட்சி." },
          { img: "assets/sample-por-4.png", title_en: "Sample Page 4 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 4 · கதைப் பகுதி", caption_en: "Continued battle sequence from the 95-page paperback edition.", caption_ta: "95 பக்க பதிப்பிலிருந்து மேலும் ஒரு மாதிரிப் பக்கம்." }
        ],
        stock: 25,
        sort: 2
      },
      {
        id: "karuvatha",
        title_ta: "KARUVATHA",
        title_en: "A YALI BOOKS Publication",
        tag: "SPECIAL OFFER · 28% OFF",
        price: 179,
        original_price: 249,
        offer_badge: "CHRISTMAS & NEW YEAR SPECIAL · 28% OFF",
        pages: 80,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Fantasy Fiction",
        language: "English",
        isbn: "978-93-346-7552-8",
        cover: "assets/cover-karuvatha.png",
        desc_en: "A YALI BOOKS English paperback publication (80 pages, Black & White Mono). Limited Period Offer: ₹179 (MRP ₹249, 25 Dec 2026 – 1 Jan 2027).",
        desc_ta: "YALI BOOKS வெளியீட்டின் 80 பக்க ஆங்கிலப் பதிப்பு (MRP ₹249 — சிறப்புச் சலுகை விலை ₹179).",
        samples: [
          { img: "assets/cover-karuvatha.png", title_en: "Cover · KARUVATHA", title_ta: "அட்டைப்படம் · KARUVATHA", caption_en: "Official cover art of KARUVATHA — A YALI BOOKS Publication.", caption_ta: "KARUVATHA நூலின் அதிகாரப்பூர்வ அட்டைப்படம்." },
          { img: "assets/banner-1.png", title_en: "Yali Royal Banner", title_ta: "யாளி அரசக் கொடி", caption_en: "From the Yali world artwork collection.", caption_ta: "யாளி உலகின் கலைக் காட்சி." },
          { img: "assets/art-yali-palace-gate.png", title_en: "Yali Palace Gate", title_ta: "யாளி அரண்மனை வாயில்", caption_en: "Twin carved Yali guardians flanking the grand sunlit gate.", caption_ta: "இரட்டை யாளி சிலைகள் காவல் காக்கும் பிரம்மாண்ட வாயில்." }
        ],
        stock: 25,
        sort: 3
      },
      {
        id: "divine-doctor",
        title_ta: "The Divine Doctor",
        title_en: "The Story of Rufaidah Al-Aslamia",
        tag: "HISTORICAL FICTION",
        price: 149,
        original_price: 0,
        offer_badge: "",
        pages: 0,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Historical Fiction",
        language: "English",
        isbn: "YALI BOOKS Edition",
        cover: "assets/cover-divine-doctor.jpg",
        desc_en: "A Historical Fiction publication telling the inspiring story of Rufaidah Al-Aslamia — English paperback mono edition by YALI BOOKS.",
        desc_ta: "ருபைதா அல்-அஸ்லமியாவின் வாழ்க்கையைச் சொல்லும் வரலாற்றுப் புனைகதை (YALI BOOKS ஆங்கிலப் பதிப்பு).",
        samples: [
          { img: "assets/cover-divine-doctor.jpg", title_en: "Cover · The Divine Doctor", title_ta: "அட்டைப்படம் · The Divine Doctor", caption_en: "The Story of Rufaidah Al-Aslamia — A Historical Fiction by YALI BOOKS.", caption_ta: "ருபைதா அல்-அஸ்லமியாவின் வரலாற்றுக் கதை அட்டைப்படம்." }
        ],
        stock: 25,
        sort: 4
      },
      {
        id: "yali-03",
        title_ta: "யாளியின் ஆட்டம்",
        title_en: "THE GAME OF THE YALIS",
        tag: "BOOK 03 · COMING SOON",
        price: 169,
        original_price: 0,
        offer_badge: "COMING SOON · Illustrated by Artist Puneet",
        pages: 85,
        coming_soon: 1,
        format: "Paperback · Mono",
        genre: "Fantasy Adventure",
        language: "Tamil",
        isbn: "To be announced",
        cover: "assets/cover-yali-aattam.png",
        desc_en: "Another exciting adventure in the world of Yalis, Tamil culture, fantasy and kingdoms. Illustrated by Artist Puneet (85 pages). Coming soon!",
        desc_ta: "தமிழ் பண்பாடு, கற்பனை மற்றும் மாய உலகம் இணையும் புதிய சாகசம். ஓவியர் புனீத் கைவண்ணத்தில் 85 பக்கங்கள் — விரைவில் வெளியீடு!",
        samples: [
          { img: "assets/cover-yali-aattam.png", title_en: "Cover · The Game of the Yalis", title_ta: "அட்டைப்படம் · யாளியின் ஆட்டம்", caption_en: "Illustrated by Artist Puneet — releasing soon.", caption_ta: "ஓவியர் புனீத் வரைந்த யாளியின் ஆட்டம் அட்டைப்படம்." },
          { img: "assets/sample-aattam-1.jpg", title_en: "Sample Page 1 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 1 · கதைப் பகுதி", caption_en: "Early preview page from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 1." },
          { img: "assets/sample-aattam-2.jpg", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Action artwork preview from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 2." },
          { img: "assets/sample-aattam-3.jpg", title_en: "Sample Page 3 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 3 · கதைப் பகுதி", caption_en: "Character and story preview from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 3." },
          { img: "assets/sample-aattam-4.png", title_en: "Yali Emblem Plate", title_ta: "யாளி இலச்சினைப் பக்கம்", caption_en: "Series emblem artwork featured in யாளியின் ஆட்டம்.", caption_ta: "யாளி தொடரின் இலச்சினைப் பக்கம்." }
        ],
        stock: 0,
        sort: 5
      }
    ];

    for (const b of seedBooks) {
      upsertBook.run(
        b.id, b.title_ta, b.title_en, b.tag, b.price, b.original_price, b.offer_badge, b.pages, b.coming_soon,
        b.format, b.genre, b.language, b.isbn, b.cover, b.desc_en, b.desc_ta, JSON.stringify(b.samples),
        b.stock, b.sort
      );
    }

    // Remove legacy trilogy bundle if present and ensure the active 4-book reader set bundle exists
    db.prepare("DELETE FROM bundles WHERE id = 'yali-trilogy'").run();
    db.prepare(`
      INSERT INTO bundles (
        id, title_ta, title_en, badge, description_en, description_ta, book_ids_json, bundle_price, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET
        title_ta = excluded.title_ta,
        title_en = excluded.title_en,
        badge = excluded.badge,
        description_en = excluded.description_en,
        description_ta = excluded.description_ta,
        book_ids_json = excluded.book_ids_json,
        bundle_price = excluded.bundle_price,
        active = 1
    `).run(
      "yali-collection",
      "முழு YALI BOOKS தொகுப்பு (4 நூல்கள் + இலவச பரிசுகள்)",
      "Complete YALI BOOKS Set (All 4 Available Titles + Free Gifts)",
      "SAVE ₹47 + FREE SHIPPING + FREE TOTE BAG & BOOKMARK",
      "Collect யாளியின் யுகம், யாளியின் போர், KARUVATHA, and The Divine Doctor together for ₹599 (regularly ₹646) with complimentary delivery and free Tote Bag + Bookmark.",
      "யாளியின் யுகம், யாளியின் போர், KARUVATHA மற்றும் The Divine Doctor ஆகிய 4 நூல்களையும் ₹599 சிறப்பு விலையில் இலவச டெலிவரி மற்றும் இலவச பை + புக்மார்க்குடன் பெறுங்கள்.",
      JSON.stringify(["yali-01", "yali-02", "karuvatha", "divine-doctor"]),
      599
    );

    db.prepare("INSERT INTO meta (key, value) VALUES ('catalog_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(CATALOG_VERSION);
  }

  const adminCount = db.prepare("SELECT COUNT(*) AS c FROM admin_users").get().c;
  if (adminCount === 0) {
    const username = process.env.ADMIN_USERNAME || "admin";
    const password = process.env.ADMIN_PASSWORD || "yali-admin-2026";
    db.prepare("INSERT INTO admin_users (username, password_hash) VALUES (?, ?)").run(
      username,
      hashPassword(password)
    );
  }
}

module.exports = {
  initDatabase,
  hashPassword,
  verifyPassword
};
