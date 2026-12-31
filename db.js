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

  ensureColumns(db);
  seedInitialData(db);
  return db;
}

function ensureColumns(db) {
  const bookCols = db.prepare("PRAGMA table_info(books)").all().map(c => c.name);
  if (!bookCols.includes("original_price")) db.exec("ALTER TABLE books ADD COLUMN original_price INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("offer_badge")) db.exec("ALTER TABLE books ADD COLUMN offer_badge TEXT NOT NULL DEFAULT ''");
  if (!bookCols.includes("pages")) db.exec("ALTER TABLE books ADD COLUMN pages INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("coming_soon")) db.exec("ALTER TABLE books ADD COLUMN coming_soon INTEGER NOT NULL DEFAULT 0");
  if (!bookCols.includes("cover_public_id")) db.exec("ALTER TABLE books ADD COLUMN cover_public_id TEXT NOT NULL DEFAULT ''");
}

function seedInitialData(db) {
  const CATALOG_VERSION = "yali-tamil-comic-v3";
  const currentVer = db.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").get()?.value;

  if (currentVer !== CATALOG_VERSION) {
    const upsertBook = db.prepare(`
      INSERT INTO books (
        id, title_ta, title_en, tag, price, original_price, offer_badge, pages, coming_soon,
        format, genre, language, isbn, cover_url, cover_public_id, description_en, description_ta,
        sample_pages_json, stock, active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        cover_public_id = excluded.cover_public_id,
        description_en = excluded.description_en,
        description_ta = excluded.description_ta,
        sample_pages_json = excluded.sample_pages_json,
        stock = excluded.stock,
        active = excluded.active,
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
        cover_public_id: "",
        desc_en: "A fantasy world of Yalis, ancient kingdoms and adventure in this Tamil comic book. Filled with imagination, ancient mysteries, and unexpected challenges.",
        desc_ta: "பண்டைய ராஜ்ஜியங்கள், மாய யாளிகள் மற்றும் எதிர்பாராத சவால்கள் நிறைந்த தமிழ் கற்பனை சாகச காமிக்ஸ்.",
        samples: [
          { img: "assets/cover-yali-yugam.png", title_en: "Cover · The Age of the Yali", title_ta: "அட்டைப்படம் · யாளியின் யுகம்", caption_en: "Two young heroes stand before the winged guardian Yali at the temple ruins.", caption_ta: "பழமையான ஆலய இடிபாடுகளில் சிறகுடைய யாளியின் முன் நிற்கும் இளம் நாயகர்கள்." },
          { img: "assets/sample-yugam-1.png", title_en: "Sample Page 1 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 1 · கதைப் பகுதி", caption_en: "Inside page from யாளியின் யுகம் — black & white mono comic panel artwork.", caption_ta: "யாளியின் யுகம் நூலின் உள்ளே இடம்பெற்றுள்ள கறுப்பு-வெள்ளை காமிக்ஸ் பக்கம்." },
          { img: "assets/sample-yugam-2.png", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Illustrated dialogue and action panels from யாளியின் யுகம்.", caption_ta: "யாளியின் யுகம் நூலின் உரையாடல் மற்றும் சாகசக் காட்சிகள்." }
        ],
        stock: 30,
        active: 1,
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
        cover_public_id: "",
        desc_en: "Enter the world of Yalis, kingdoms and warriors. Continues the fantasy adventure with battles, courage, friendship, and high-stakes conflict.",
        desc_ta: "போர்கள், வீரம், நட்பு மற்றும் சவால்கள் நிறைந்த யாளி உலகின் விறுவிறுப்பான இரண்டாம் பாகம்.",
        samples: [
          { img: "assets/cover-yali-por.png", title_en: "Cover · The War of the Yali", title_ta: "அட்டைப்படம் · யாளியின் போர்", caption_en: "Armed with a silambam staff, the hero confronts a towering hooded adversary.", caption_ta: "சிலம்புக் கோலுடன் மர்ம உருவத்தை எதிர்கொள்ளும் வீரன்." },
          { img: "assets/sample-por-1.png", title_en: "Sample Page 1 · About the Yali", title_ta: "மாதிரிப் பக்கம் 1 · யாளி அறிமுகம்", caption_en: "Temple sculpture lore and mythological introduction from யாளியின் போர்.", caption_ta: "பழமையான தமிழ் சிற்பங்கள் மற்றும் யாளி பற்றிய அறிமுகப் பக்கம்." },
          { img: "assets/sample-por-2.png", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Action and storytelling panels inside யாளியின் போர்.", caption_ta: "யாளியின் போர் நூலின் கதைப் பக்கம்." },
          { img: "assets/sample-por-3.png", title_en: "Sample Page 3 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 3 · கதைப் பகுதி", caption_en: "Warrior scenes and world-building inside யாளியின் போர்.", caption_ta: "யாளியின் போர் நூலின் சாகசக் காட்சி." },
          { img: "assets/sample-por-4.png", title_en: "Sample Page 4 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 4 · கதைப் பகுதி", caption_en: "Continued battle sequence from the 95-page paperback edition.", caption_ta: "95 பக்க பதிப்பிலிருந்து மேலும் ஒரு மாதிரிப் பக்கம்." }
        ],
        stock: 24,
        active: 1,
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
        cover_public_id: "",
        desc_en: "A YALI BOOKS English paperback publication (80 pages, Black & White Mono). Limited Period Offer: ₹179 (MRP ₹249, 25 Dec 2026 – 1 Jan 2027).",
        desc_ta: "YALI BOOKS வெளியீட்டின் 80 பக்க ஆங்கிலப் பதிப்பு (MRP ₹249 — சிறப்புச் சலுகை விலை ₹179).",
        samples: [
          { img: "assets/cover-karuvatha.png", title_en: "Cover · KARUVATHA", title_ta: "அட்டைப்படம் · KARUVATHA", caption_en: "Official cover art of KARUVATHA — A YALI BOOKS Publication.", caption_ta: "KARUVATHA நூலின் அதிகாரப்பூர்வ அட்டைப்படம்." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798727998/yali-comics/samples/karuvatha/as4qlwolpglvtgwe48vj.jpg", public_id: "yali-comics/samples/karuvatha/as4qlwolpglvtgwe48vj", title_en: "Sample Page 6", title_ta: "மாதிரிப் பக்கம் 6", caption_en: "A YALI BOOKS Publication — interior preview page 6.", caption_ta: "KARUVATHA — மாதிரிப் பக்கம் 6." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798727997/yali-comics/samples/karuvatha/nalgstzxtiftcerjrgyk.jpg", public_id: "yali-comics/samples/karuvatha/nalgstzxtiftcerjrgyk", title_en: "Sample Page 5", title_ta: "மாதிரிப் பக்கம் 5", caption_en: "A YALI BOOKS Publication — interior preview page 5.", caption_ta: "KARUVATHA — மாதிரிப் பக்கம் 5." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798727995/yali-comics/samples/karuvatha/lrkfzpnviobuz7y3u9mg.jpg", public_id: "yali-comics/samples/karuvatha/lrkfzpnviobuz7y3u9mg", title_en: "Sample Page 4", title_ta: "மாதிரிப் பக்கம் 4", caption_en: "A YALI BOOKS Publication — interior preview page 4.", caption_ta: "KARUVATHA — மாதிரிப் பக்கம் 4." }
        ],
        stock: 25,
        active: 1,
        sort: 3
      },
      {
        id: "divine-doctor",
        title_ta: "The Divine Doctor",
        title_en: "The Story of Rufaidah Al-Aslamia",
        tag: "HISTORICAL FICTION",
        price: 199,
        original_price: 0,
        offer_badge: "",
        pages: 0,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Historical Fiction",
        language: "English",
        isbn: "YALI BOOKS Edition",
        cover: "assets/cover-divine-doctor.jpg",
        cover_public_id: "",
        desc_en: "A Historical Fiction publication telling the inspiring story of Rufaidah Al-Aslamia — English paperback mono edition by YALI BOOKS.",
        desc_ta: "ருபைதா அல்-அஸ்லமியாவின் வாழ்க்கையைச் சொல்லும் வரலாற்றுப் புனைகதை (YALI BOOKS ஆங்கிலப் பதிப்பு).",
        samples: [
          { img: "assets/cover-divine-doctor.jpg", title_en: "Cover · The Divine Doctor", title_ta: "அட்டைப்படம் · The Divine Doctor", caption_en: "The Story of Rufaidah Al-Aslamia — A Historical Fiction by YALI BOOKS.", caption_ta: "ருபைதா அல்-அஸ்லமியாவின் வரலாற்றுக் கதை அட்டைப்படம்." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798609493/yali-comics/samples/divine-doctor/zt7ilnyyg86kxgp4dqx6.jpg", public_id: "yali-comics/samples/divine-doctor/zt7ilnyyg86kxgp4dqx6", title_en: "Sample Page 2", title_ta: "மாதிரிப் பக்கம் 2", caption_en: "The Story of Rufaidah Al-Aslamia — interior preview page 2.", caption_ta: "The Divine Doctor — மாதிரிப் பக்கம் 2." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798609494/yali-comics/samples/divine-doctor/a6ubgy6xhtshnehyiaq5.jpg", public_id: "yali-comics/samples/divine-doctor/a6ubgy6xhtshnehyiaq5", title_en: "Sample Page 3", title_ta: "மாதிரிப் பக்கம் 3", caption_en: "The Story of Rufaidah Al-Aslamia — interior preview page 3.", caption_ta: "The Divine Doctor — மாதிரிப் பக்கம் 3." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798609495/yali-comics/samples/divine-doctor/bhbeyr5isutrukixy70i.jpg", public_id: "yali-comics/samples/divine-doctor/bhbeyr5isutrukixy70i", title_en: "Sample Page 4", title_ta: "மாதிரிப் பக்கம் 4", caption_en: "The Story of Rufaidah Al-Aslamia — interior preview page 4.", caption_ta: "The Divine Doctor — மாதிரிப் பக்கம் 4." }
        ],
        stock: 25,
        active: 1,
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
        cover_public_id: "",
        desc_en: "Another exciting adventure in the world of Yalis, Tamil culture, fantasy and kingdoms. Illustrated by Artist Puneet (85 pages). Coming soon!",
        desc_ta: "தமிழ் பண்பாடு, கற்பனை மற்றும் மாய உலகம் இணையும் புதிய சாகசம். ஓவியர் புனீத் கைவண்ணத்தில் 85 பக்கங்கள் — விரைவில் வெளியீடு!",
        samples: [
          { img: "assets/cover-yali-aattam.png", title_en: "Cover · The Game of the Yalis", title_ta: "அட்டைப்படம் · யாளியின் ஆட்டம்", caption_en: "Illustrated by Artist Puneet — releasing soon.", caption_ta: "ஓவியர் புனீத் வரைந்த யாளியின் ஆட்டம் அட்டைப்படம்." },
          { img: "assets/sample-aattam-1.jpg", title_en: "Sample Page 1 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 1 · கதைப் பகுதி", caption_en: "Early preview page from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 1." },
          { img: "assets/sample-aattam-2.jpg", title_en: "Sample Page 2 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 2 · கதைப் பகுதி", caption_en: "Action artwork preview from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 2." },
          { img: "assets/sample-aattam-3.jpg", title_en: "Sample Page 3 · Comic Interior", title_ta: "மாதிரிப் பக்கம் 3 · கதைப் பகுதி", caption_en: "Character and story preview from யாளியின் ஆட்டம்.", caption_ta: "யாளியின் ஆட்டம் நூலின் முன்னோட்டப் பக்கம் 3." },
          { img: "assets/sample-aattam-4.png", title_en: "Yali Emblem Plate", title_ta: "யாளி இலச்சினைப் பக்கம்", caption_en: "Series emblem artwork featured in யாளியின் ஆட்டம்.", caption_ta: "யாளி தொடரின் இலச்சினைப் பக்கம்." }
        ],
        stock: 20,
        active: 1,
        sort: 5
      },
      {
        id: "joan",
        title_ta: "ஜோ வின் பயணம்",
        title_en: "JOURNEY OF JOAN",
        tag: "BOOK-6",
        price: 199,
        original_price: 0,
        offer_badge: "",
        pages: 0,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Fiction",
        language: "Tamil",
        isbn: "To be announced",
        cover: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728492/yali-comics/covers/joan/qhayxb8mnp4cdmcydzbv.jpg",
        cover_public_id: "yali-comics/covers/joan/qhayxb8mnp4cdmcydzbv",
        desc_en: "Genre: Historical / Biography / Adventure\n\nDiscover the extraordinary journey of Joan of Arc, the young French heroine who changed the course of history.\n\nBorn into a humble family, Joan believed she had a divine mission to help France during a time of war. Despite facing enormous challenges, opposition and danger, she demonstrated remarkable courage, faith and determination.\n\nFollow her journey from an ordinary young girl to a legendary historical figure whose bravery continues to inspire generations.\n\nA powerful story of faith, sacrifice, courage and determination.",
        desc_ta: "",
        samples: [
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728473/yali-comics/samples/joan/lvrj5ldf6kxjm7he2iat.jpg", public_id: "yali-comics/samples/joan/lvrj5ldf6kxjm7he2iat", title_en: "Sample Page 1", title_ta: "மாதிரிப் பக்கம் 1", caption_en: "JOURNEY OF JOAN — interior preview page 1.", caption_ta: "ஜோ வின் பயணம் — மாதிரிப் பக்கம் 1." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728679/yali-comics/samples/joan/xxsldql3b5vsyccmdv0c.jpg", public_id: "yali-comics/samples/joan/xxsldql3b5vsyccmdv0c", title_en: "Sample Page 3", title_ta: "மாதிரிப் பக்கம் 3", caption_en: "JOURNEY OF JOAN — interior preview page 3.", caption_ta: "ஜோ வின் பயணம் — மாதிரிப் பக்கம் 3." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728678/yali-comics/samples/joan/eovrqoqd5oa7ya5i54o8.jpg", public_id: "yali-comics/samples/joan/eovrqoqd5oa7ya5i54o8", title_en: "Sample Page 2", title_ta: "மாதிரிப் பக்கம் 2", caption_en: "JOURNEY OF JOAN — interior preview page 2.", caption_ta: "ஜோ வின் பயணம் — மாதிரிப் பக்கம் 2." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728681/yali-comics/samples/joan/ye4cs9okftvgfn9844cx.jpg", public_id: "yali-comics/samples/joan/ye4cs9okftvgfn9844cx", title_en: "Sample Page 4", title_ta: "மாதிரிப் பக்கம் 4", caption_en: "JOURNEY OF JOAN — interior preview page 4.", caption_ta: "ஜோ வின் பயணம் — மாதிரிப் பக்கம் 4." }
        ],
        stock: 25,
        active: 1,
        sort: 99
      },
      {
        id: "queenofmadurai",
        title_ta: "மதுரை ராணி – அல்லியின் புராணம்",
        title_en: "QUEEN OF MADURAI – THE LEGEND OF ALLI",
        tag: "BOOK-7",
        price: 249,
        original_price: 0,
        offer_badge: "",
        pages: 0,
        coming_soon: 0,
        format: "Paperback · Mono",
        genre: "Fiction",
        language: "Tamil",
        isbn: "To be announced",
        cover: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728929/yali-comics/covers/queenofmadurai/jskamdwiym53ouqcqshe.jpg",
        cover_public_id: "yali-comics/covers/queenofmadurai/jskamdwiym53ouqcqshe",
        desc_en: "Enter the fascinating world of ancient Tamil history through the legendary story of Alli Rani, the warrior queen associated with the traditions of Madurai and Sri Lankan legends.\nDiscover a world of royal kingdoms, ancient traditions, ambition, courage and power. Follow the extraordinary journey of a queen whose strength and determination challenge the expectations of her time.\nA historical adventure inspired by Tamil heritage and legendary traditions, bringing the remarkable world of ancient queens to life.",
        desc_ta: "",
        samples: [
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728948/yali-comics/samples/queenofmadurai/oh2fn7gbby4r1ae6egzt.jpg", public_id: "yali-comics/samples/queenofmadurai/oh2fn7gbby4r1ae6egzt", title_en: "Sample Page 2", title_ta: "மாதிரிப் பக்கம் 2", caption_en: "QUEEN OF MADURAI – THE LEGEND OF ALLI — interior preview page 2.", caption_ta: "மதுரை ராணி – அல்லியின் புராணம் — மாதிரிப் பக்கம் 2." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728949/yali-comics/samples/queenofmadurai/pn3wykpcge3lgbtsojgw.jpg", public_id: "yali-comics/samples/queenofmadurai/pn3wykpcge3lgbtsojgw", title_en: "Sample Page 3", title_ta: "மாதிரிப் பக்கம் 3", caption_en: "QUEEN OF MADURAI – THE LEGEND OF ALLI — interior preview page 3.", caption_ta: "மதுரை ராணி – அல்லியின் புராணம் — மாதிரிப் பக்கம் 3." },
          { img: "https://res.cloudinary.com/qke3m94x/image/upload/v1798728946/yali-comics/samples/queenofmadurai/jgjoawjww6ghn5l1zfdy.jpg", public_id: "yali-comics/samples/queenofmadurai/jgjoawjww6ghn5l1zfdy", title_en: "Sample Page 1", title_ta: "மாதிரிப் பக்கம் 1", caption_en: "QUEEN OF MADURAI – THE LEGEND OF ALLI — interior preview page 1.", caption_ta: "மதுரை ராணி – அல்லியின் புராணம் — மாதிரிப் பக்கம் 1." }
        ],
        stock: 25,
        active: 1,
        sort: 99
      }
    ];

    for (const b of seedBooks) {
      upsertBook.run(
        b.id, b.title_ta, b.title_en, b.tag, b.price, b.original_price, b.offer_badge, b.pages, b.coming_soon,
        b.format, b.genre, b.language, b.isbn, b.cover, b.cover_public_id, b.desc_en, b.desc_ta, JSON.stringify(b.samples),
        b.stock, b.active, b.sort
      );
    }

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
      "SAVE ₹47 + FREE TOTE BAG & BOOKMARK",
      "Collect யாளியின் யுகம், யாளியின் போர், KARUVATHA, and The Divine Doctor together for ₹599 (regularly ₹646) with complimentary Tote Bag + Bookmark.",
      "யாளியின் யுகம், யாளியின் போர், KARUVATHA மற்றும் The Divine Doctor ஆகிய 4 நூல்களையும் ₹599 சிறப்பு விலையில் இலவச பை + புக்மார்க்குடன் பெறுங்கள்.",
      JSON.stringify(["yali-01", "yali-02", "karuvatha", "divine-doctor"]),
      599
    );

    db.prepare("INSERT INTO meta (key, value) VALUES ('catalog_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(CATALOG_VERSION);
  }

  const username = String(process.env.ADMIN_USERNAME || "admin").trim() || "admin";
  const envPassword = process.env.ADMIN_PASSWORD;
  const adminCount = db.prepare("SELECT COUNT(*) AS c FROM admin_users").get().c;
  if (adminCount === 0) {
    const password = envPassword || "yali-admin-2026";
    db.prepare("INSERT INTO admin_users (username, password_hash) VALUES (?, ?)").run(
      username,
      hashPassword(password)
    );
  } else if (typeof envPassword === "string" && envPassword.length > 0) {
    const existing = db.prepare("SELECT id, password_hash FROM admin_users WHERE username = ?").get(username);
    if (!existing) {
      db.prepare("INSERT INTO admin_users (username, password_hash) VALUES (?, ?)").run(
        username,
        hashPassword(envPassword)
      );
    } else if (!verifyPassword(envPassword, existing.password_hash)) {
      db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = ?").run(
        hashPassword(envPassword),
        existing.id
      );
    }
  }
}

module.exports = {
  initDatabase,
  hashPassword,
  verifyPassword
};
