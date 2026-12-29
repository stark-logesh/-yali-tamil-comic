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

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title_ta TEXT NOT NULL,
      title_en TEXT NOT NULL,
      tag TEXT NOT NULL,
      price INTEGER NOT NULL CHECK(price > 0),
      format TEXT NOT NULL DEFAULT 'Mono',
      genre TEXT NOT NULL DEFAULT 'Fiction',
      language TEXT NOT NULL DEFAULT 'Tamil',
      isbn TEXT NOT NULL DEFAULT 'To be announced',
      cover_url TEXT NOT NULL,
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
  ensureOrdersIdempotencyColumn(db);
  seedInitialData(db);
  return db;
}

function ensureOrdersIdempotencyColumn(db) {
  const cols = db.prepare("PRAGMA table_info(orders)").all().map(c => c.name);
  if (!cols.includes("idempotency_key")) {
    db.exec("ALTER TABLE orders ADD COLUMN idempotency_key TEXT");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL");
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
  const bookCount = db.prepare("SELECT COUNT(*) AS c FROM books").get().c;
  if (bookCount === 0) {
    const insertBook = db.prepare(`
      INSERT INTO books (
        id, title_ta, title_en, tag, price, format, genre, language, isbn,
        cover_url, description_en, description_ta, sample_pages_json, stock, active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    const seedBooks = [
      {
        id: "yali-01",
        title_ta: "யாளியின் யுகம்",
        title_en: "Yaliyin Yugam",
        tag: "BOOK 01",
        price: 149,
        isbn: "978-93-5937-636-3",
        cover: "assets/book-1-yaliyin-yugam.png",
        desc_en: "The opening chapter of the Yali Comics Series. Discover the mythical guardian, ancient temple citadels, and a journey built to spark children's imagination and love for Tamil reading.",
        desc_ta: "யாளி காமிக்ஸ் தொடரின் முதல் நூல். புராதன ஆலயக் கோட்டைகள், மாய யாளி, மற்றும் குழந்தைகளின் கற்பனைத்திறனைத் தூண்டும் சாகசப் பயணம்.",
        samples: [
          { img: "assets/book-1-yaliyin-yugam.png", title_en: "Cover Art · Yaliyin Yugam", title_ta: "அட்டைப்படம் · யாளியின் யுகம்", caption_en: "Two young heroes stand before the winged guardian Yali at the temple ruins.", caption_ta: "பழமையான ஆலய இடிபாடுகளில் சிறகுடைய யாளியின் முன் நிற்கும் இளம் நாயகர்கள்." },
          { img: "assets/art-temple-banners.png", title_en: "World Preview · The Temple Citadel", title_ta: "உலகக் காட்சி · யாளிக் கொடி ஆலயம்", caption_en: "The great stepped sanctuary flying the royal blue banners of the Yali clan.", caption_ta: "யாளி குலத்தின் நீலக் கொடிகள் பறக்கும் பிரம்மாண்ட ஆலயக் கோட்டை." },
          { img: "assets/art-yali-forest.png", title_en: "Story Moment · Forest Encounter", title_ta: "கதைக் காட்சி · காட்டுச் சந்திப்பு", caption_en: "An unexpected encounter deep within the glowing forest.", caption_ta: "ஒளிரும் காட்டின் ஆழத்தில் நிகழும் எதிர்பாராத சந்திப்பு." },
          { img: "assets/art-ancient-scroll.png", title_en: "Lore Preview · Ancient Scroll", title_ta: "தொன்மம் · பண்டைய ஓலைச்சுவடி", caption_en: "Forgotten legends of colossal beasts etched into ancient parchment.", caption_ta: "பண்டைய ஓலைச்சுவடிகளில் பொறிக்கப்பட்ட மாய உயிரினங்களின் கதைகள்." }
        ],
        stock: 30,
        sort: 1
      },
      {
        id: "yali-02",
        title_ta: "யாளியின் போர்",
        title_en: "Yaliyin Por",
        tag: "BOOK 02",
        price: 169,
        isbn: "978-93-344-8276-8",
        cover: "assets/book-2-yaliyin-por.jpg",
        desc_en: "The saga intensifies as silambam mastery meets shadowy threats in ancient stone halls. Courage, heritage martial arts, and high-stakes Tamil fantasy action.",
        desc_ta: "சிலம்பக் கலையும் பண்டைய வீரமும் மர்ம நிழல்களை எதிர்கொள்ளும் விறுவிறுப்பான இரண்டாம் பாகம்.",
        samples: [
          { img: "assets/book-2-yaliyin-por.jpg", title_en: "Cover Art · Yaliyin Por", title_ta: "அட்டைப்படம் · யாளியின் போர்", caption_en: "Armed with a silambam staff, the hero confronts a towering hooded adversary.", caption_ta: "சிலம்புக் கோலுடன் மர்ம உருவத்தை எதிர்கொள்ளும் வீரன்." },
          { img: "assets/art-fortified-kingdom.png", title_en: "Realm Preview · Fortified Kingdom", title_ta: "உலகக் காட்சி · கோட்டை நகரம்", caption_en: "A sprawling river-guarded stone kingdom preparing for conflict.", caption_ta: "ஆற்றால் சூழப்பட்ட பிரம்மாண்ட கற்கோட்டை நகரம்." },
          { img: "assets/art-war-machines.png", title_en: "Battle Preview · The Yali Legion", title_ta: "போர்க் காட்சி · யாளி படை", caption_en: "Armored siege engines bearing the crimson Makara Yali crest.", caption_ta: "செந்நிற மகர யாளி முத்திரையுடன் முன்னேறும் போர்ப் படைகள்." },
          { img: "assets/art-sun-temple.png", title_en: "Sanctuary Preview · Royal Keep", title_ta: "கோட்டைக் காட்சி · அரச வளாகம்", caption_en: "Guards stand watch beneath the golden sun spire.", caption_ta: "பொற்சூரியக் கலசத்தின் கீழ் காவல் காக்கும் வீரர்கள்." }
        ],
        stock: 25,
        sort: 2
      },
      {
        id: "yali-03",
        title_ta: "யாளியின் ஆட்டம்",
        title_en: "Yaliyin Aattam",
        tag: "BOOK 03",
        price: 169,
        isbn: "To be announced",
        cover: "assets/book-3-yaliyin-aattam.png",
        desc_en: "Darker realms awaken in the third volume: fierce mythical beasts, royal alliances, and subterranean mysteries test the guardians of the Yali realm.",
        desc_ta: "மூன்றாம் பாகத்தில் விழித்தெழும் இருள் உலகம் — மாய அரக்கர்கள், அரச கூட்டணிகள் மற்றும் பாதாள மர்மங்கள்.",
        samples: [
          { img: "assets/book-3-yaliyin-aattam.png", title_en: "Cover Art · Yaliyin Aattam", title_ta: "அட்டைப்படம் · யாளியின் ஆட்டம்", caption_en: "Heroes, kings, and ancient beasts collide under the shadow of a fierce spirit.", caption_ta: "வீரர்களும் மன்னரும் மாய உயிரினங்களும் மோதும் ஆட்டக் களம்." },
          { img: "assets/art-asura-guardian.png", title_en: "Character Sheet · Mythic Warrior Spirit", title_ta: "கதாபாத்திரம் · மாய அசுர வீரன்", caption_en: "A fiery horned adversary adorned in traditional battle ornaments.", caption_ta: "பாரம்பரிய போர் ஆபரணங்களுடன் கூடிய ஆக்ரோஷமான மாய எதிரி." },
          { img: "assets/art-centipede-spirit.png", title_en: "Creature Sheet · Centipede Spirit", title_ta: "உயிரினம் · பூரான் அரக்கன்", caption_en: "One of the deadly subterranean creatures lurking in the deep caverns.", caption_ta: "ஆழமான குகைகளில் பதுங்கியிருக்கும் கொடிய மாய உயிரினம்." },
          { img: "assets/art-cavern-spire.png", title_en: "Realm Preview · Rooted Cavern Spire", title_ta: "உலகக் காட்சி · பாதாளக் கோபுரம்", caption_en: "An ancient twisted citadel carved beneath subterranean vaults.", caption_ta: "நிலத்தடி குகைக்குள் செதுக்கப்பட்ட புராதன மர்ம கோபுரம்." }
        ],
        stock: 20,
        sort: 3
      }
    ];

    for (const b of seedBooks) {
      insertBook.run(
        b.id, b.title_ta, b.title_en, b.tag, b.price, "Mono", "Fiction", "Tamil", b.isbn,
        b.cover, b.desc_en, b.desc_ta, JSON.stringify(b.samples), b.stock, b.sort
      );
    }
  }

  const bundleCount = db.prepare("SELECT COUNT(*) AS c FROM bundles").get().c;
  if (bundleCount === 0) {
    db.prepare(`
      INSERT INTO bundles (
        id, title_ta, title_en, badge, description_en, description_ta, book_ids_json, bundle_price, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      "yali-trilogy",
      "முழு யாளி தொகுப்பு (3 நூல்கள்)",
      "Complete Yali Trilogy Set (All 3 Books)",
      "SAVE ₹38 + FREE SHIPPING",
      "Collect யாளியின் யுகம், யாளியின் போர், and யாளியின் ஆட்டம் together at a special reader bundle price with complimentary delivery.",
      "யாளியின் யுகம், யாளியின் போர், யாளியின் ஆட்டம் ஆகிய மூன்று நூல்களையும் சிறப்புச் சலுகை விலையிலும் இலவச அஞ்சலிலும் பெறுங்கள்.",
      JSON.stringify(["yali-01", "yali-02", "yali-03"]),
      449
    );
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
