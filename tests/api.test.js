const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { initDatabase } = require("../db");
const { createApp } = require("../server");

async function startTestServer(extraOpts = {}) {
  const app = createApp({ dbPath: ":memory:", ...extraOpts });
  const server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  return { server, base, app };
}

test("Storefront catalog, healthcheck, security whitelist, WhatsApp order flow, and stock rules", async t => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());

  // 0. Healthcheck for Render
  const healthRes = await fetch(`${base}/healthz`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);

  // 1. Security: never expose .env, server.js, or db files
  for (const sensitive of ["/.env", "/server.js", "/db.js", "/data/yali.db"]) {
    const r = await fetch(base + sensitive);
    assert.equal(r.status, 404, `Expected 404 for ${sensitive}`);
  }

  // 2. Razorpay verification & webhook endpoints removed/disabled
  const rzpVerify = await fetch(`${base}/api/payments/razorpay/verify`, { method: "POST" });
  assert.equal(rzpVerify.status, 404);
  const rzpWebhook = await fetch(`${base}/api/payments/razorpay/webhook`, { method: "POST" });
  assert.equal(rzpWebhook.status, 404);

  // 3. Catalog endpoint (5 books including coming soon யாளியின் ஆட்டம் + 4-book bundle)
  const catRes = await fetch(`${base}/api/catalog`);
  assert.equal(catRes.status, 200);
  const cat = await catRes.json();
  assert.equal(cat.books.length, 5);
  assert.equal(cat.bundles.length, 1);
  assert.equal(cat.books.find(b => b.id === "yali-03").coming_soon, true);
  assert.equal(cat.shipping.standardFee, 40);
  assert.equal(cat.shipping.freeThreshold, 449);
  assert.equal(cat.paymentMode, undefined);

  // 4. Reject COD, WHATSAPP_UPI, and RAZORPAY payment methods
  for (const disallowed of ["COD", "WHATSAPP_UPI", "RAZORPAY"]) {
    const badMethodRes = await fetch(`${base}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_name: "Test",
        phone: "9876543210",
        address: "Madurai",
        pincode: "625001",
        payment_method: disallowed,
        items: [{ type: "book", id: "yali-01", qty: 1 }]
      })
    });
    assert.equal(badMethodRes.status, 400, `Expected 400 for payment_method=${disallowed}`);
  }

  // 5. Single book WhatsApp order -> adds ₹40 shipping (149 + 40 = 189), status AWAITING_CONFIRMATION
  const waRes = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Arun Kumar",
      phone: "9876543210",
      address: "12 Temple Street, Madurai",
      pincode: "625001",
      items: [{ type: "book", id: "yali-01", qty: 1 }]
    })
  });
  assert.equal(waRes.status, 201);
  const waData = await waRes.json();
  assert.ok(waData.order.order_ref.startsWith("YALI-"));
  assert.equal(waData.order.subtotal, 149);
  assert.equal(waData.order.shipping_fee, 40);
  assert.equal(waData.order.total, 189);
  assert.equal(waData.order.payment_method, "WHATSAPP");
  assert.equal(waData.order.payment_status, "AWAITING_CONFIRMATION");
  assert.equal(waData.order.order_status, "PLACED");
  assert.equal(waData.razorpay, undefined);

  // 5b. Duplicate submission with same idempotency_key returns existing order without deducting stock twice
  const dupKey = "dup-test-key-001";
  const firstReq = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Priya",
      phone: "9876501234",
      address: "Madurai",
      pincode: "625001",
      idempotency_key: dupKey,
      items: [{ type: "book", id: "yali-02", qty: 2 }]
    })
  });
  assert.equal(firstReq.status, 201);
  const firstData = await firstReq.json();

  const secondReq = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Priya",
      phone: "9876501234",
      address: "Madurai",
      pincode: "625001",
      idempotency_key: dupKey,
      items: [{ type: "book", id: "yali-02", qty: 2 }]
    })
  });
  assert.equal(secondReq.status, 200);
  const secondData = await secondReq.json();
  assert.equal(secondData.duplicate, true);
  assert.equal(secondData.order.order_ref, firstData.order.order_ref);

  const catAfterDup = await (await fetch(`${base}/api/catalog`)).json();
  assert.equal(catAfterDup.books.find(b => b.id === "yali-02").stock, 23);

  // 6. All 4 available books -> Collection ₹47 discount + FREE shipping (646 - 47 = 599), status AWAITING_CONFIRMATION
  const setRes = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Kaviya",
      phone: "9123456789",
      address: "45 Anna Salai, Chennai",
      pincode: "600002",
      payment_method: "WHATSAPP",
      items: [
        { type: "book", id: "yali-01", qty: 1 },
        { type: "book", id: "yali-02", qty: 1 },
        { type: "book", id: "karuvatha", qty: 1 },
        { type: "book", id: "divine-doctor", qty: 1 }
      ]
    })
  });
  assert.equal(setRes.status, 201);
  const setData = await setRes.json();
  assert.equal(setData.order.subtotal, 646);
  assert.equal(setData.order.discount, 47);
  assert.equal(setData.order.shipping_fee, 0);
  assert.equal(setData.order.total, 599);
  assert.equal(setData.order.payment_status, "AWAITING_CONFIRMATION");
  assert.equal(setData.order.order_status, "PLACED");

  // 7. Order tracking requires matching phone digits & returns awaiting WhatsApp event
  const badTrack = await fetch(`${base}/api/orders/track?ref=${setData.order.order_ref}&phone=0000`);
  assert.equal(badTrack.status, 404);
  const okTrack = await fetch(`${base}/api/orders/track?ref=${setData.order.order_ref}&phone=6789`);
  assert.equal(okTrack.status, 200);
  const trackData = await okTrack.json();
  assert.equal(trackData.order.order_status, "PLACED");
  assert.equal(trackData.order.payment_status, "AWAITING_CONFIRMATION");
  assert.match(trackData.order.events[0].note, /WhatsApp/i);

  // 8. Reject coming-soon book & overselling
  const soonRes = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Early Fan",
      phone: "9988776655",
      address: "Coimbatore",
      pincode: "641001",
      items: [{ type: "book", id: "yali-03", qty: 1 }]
    })
  });
  assert.equal(soonRes.status, 400);

  const overRes = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Bulk Buyer",
      phone: "9988776655",
      address: "Coimbatore",
      pincode: "641001",
      items: [{ type: "book", id: "karuvatha", qty: 50 }]
    })
  });
  assert.equal(overRes.status, 400);
});

test("Admin auth, order fulfillment, stock restoration on cancel, book delete, and inquiries", async t => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());

  const unauth = await fetch(`${base}/api/admin/dashboard`);
  assert.equal(unauth.status, 401);

  const inqRes = await fetch(`${base}/api/inquiries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Meena",
      email: "meena@example.com",
      message: "Do you ship 20 copies to Trichy school?"
    })
  });
  assert.equal(inqRes.status, 201);

  const ordRes = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer_name: "Senthil",
      phone: "9000011111",
      address: "Trichy",
      pincode: "620001",
      items: [{ type: "book", id: "karuvatha", qty: 2 }]
    })
  });
  assert.equal(ordRes.status, 201);

  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME || "admin",
      password: process.env.ADMIN_PASSWORD || "yali-admin-2026"
    })
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get("set-cookie").split(";")[0];

  const dashRes = await fetch(`${base}/api/admin/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(dash.orders.length, 1);
  assert.equal(dash.inquiries.length, 1);
  assert.equal(dash.books.find(b => b.id === "karuvatha").stock, 23);

  // Confirm & mark paid manually by admin, then cancel to test stock restore
  const shipRes = await fetch(`${base}/api/admin/orders/${dash.orders[0].id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      order_status: "SHIPPED",
      payment_status: "PAID",
      courier_name: "India Post",
      tracking_number: "IN123"
    })
  });
  assert.equal(shipRes.status, 200);
  const shipped = await shipRes.json();
  assert.equal(shipped.order.order_status, "SHIPPED");
  assert.equal(shipped.order.payment_status, "PAID");
  assert.equal(shipped.order.tracking_number, "IN123");

  const cancelRes = await fetch(`${base}/api/admin/orders/${dash.orders[0].id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ order_status: "CANCELLED" })
  });
  assert.equal(cancelRes.status, 200);

  const dashAfter = await (await fetch(`${base}/api/admin/dashboard`, { headers: { Cookie: cookie } })).json();
  assert.equal(dashAfter.books.find(b => b.id === "karuvatha").stock, 25);

  // Book delete route
  const unauthDel = await fetch(`${base}/api/admin/books/divine-doctor`, { method: "DELETE" });
  assert.equal(unauthDel.status, 401);

  const missingDel = await fetch(`${base}/api/admin/books/nonexistent`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(missingDel.status, 404);

  const delRes = await fetch(`${base}/api/admin/books/divine-doctor`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(delRes.status, 200);
  const catAfterDel = await (await fetch(`${base}/api/catalog`)).json();
  assert.equal(catAfterDel.books.length, 4);
  assert.equal(catAfterDel.bundles.length, 0);
});

test("Non-destructive SQLite migration preserves existing orders while allowing WHATSAPP", t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yali-migrate-"));
  const dbPath = path.join(tmpDir, "legacy.db");
  let migrated = null;
  t.after(() => {
    try { if (migrated) migrated.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Create legacy schema with old CHECK(payment_method IN ('COD', 'RAZORPAY')) and existing record
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE orders (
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
      payment_method TEXT NOT NULL CHECK(payment_method IN ('COD', 'RAZORPAY')),
      payment_status TEXT NOT NULL DEFAULT 'PENDING',
      razorpay_order_id TEXT DEFAULT '',
      razorpay_payment_id TEXT DEFAULT '',
      order_status TEXT NOT NULL DEFAULT 'PLACED',
      courier_name TEXT NOT NULL DEFAULT '',
      tracking_number TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE order_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO orders (order_ref, customer_name, phone, address, pincode, items_json, subtotal, total, payment_method, payment_status)
    VALUES ('YALI-LEGACY-1', 'Existing Buyer', '9876500000', 'Salem', '636001', '[]', 149, 189, 'COD', 'COD_PENDING');
    INSERT INTO order_events (order_id, status, note) VALUES (1, 'PLACED', 'Legacy order');
  `);
  legacy.close();

  migrated = initDatabase(dbPath);

  const existing = migrated.prepare("SELECT * FROM orders WHERE order_ref = 'YALI-LEGACY-1'").get();
  assert.ok(existing);
  assert.equal(existing.customer_name, "Existing Buyer");
  const events = migrated.prepare("SELECT * FROM order_events WHERE order_id = ?").all(existing.id);
  assert.equal(events.length, 1);

  migrated.prepare(`
    INSERT INTO orders (order_ref, customer_name, phone, address, pincode, items_json, subtotal, total, payment_method, payment_status, idempotency_key)
    VALUES ('YALI-NEW-2', 'WhatsApp Buyer', '9876511111', 'Erode', '638001', '[]', 149, 189, 'WHATSAPP', 'AWAITING_CONFIRMATION', 'idem-2')
  `).run();
  assert.equal(migrated.prepare("SELECT COUNT(*) c FROM orders").get().c, 2);
});

function makePngBuffer(size = 32) {
  const buf = Buffer.alloc(Math.max(16, size), 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return buf;
}

function makeJpegBuffer(size = 32) {
  const buf = Buffer.alloc(Math.max(16, size), 0);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(buf, 0);
  return buf;
}

test("Cloudinary upload auth, validation (format & 5 MB limit), and unconfigured 503", async t => {
  const { server, base } = await startTestServer({
    cloudinaryCloudName: "",
    cloudinaryApiKey: "",
    cloudinaryApiSecret: ""
  });
  t.after(() => server.close());

  // 1. Unauthenticated requests must be rejected with 401
  const fdUnauth = new FormData();
  fdUnauth.append("cover", new Blob([makePngBuffer()], { type: "image/png" }), "cover.png");
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "POST", body: fdUnauth })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "DELETE" })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples`, { method: "POST", body: fdUnauth })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: [0, 1, 2] }) })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples/0`, { method: "DELETE" })).status, 401);

  // Login as admin
  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME || "admin",
      password: process.env.ADMIN_PASSWORD || "yali-admin-2026"
    })
  });
  const cookie = loginRes.headers.get("set-cookie").split(";")[0];

  // 2. Reject unsupported file extension / MIME
  const badExt = new FormData();
  badExt.append("cover", new Blob([Buffer.from("hello")], { type: "text/plain" }), "note.txt");
  const badExtRes = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: badExt
  });
  assert.equal(badExtRes.status, 400);

  // 3. Reject spoofed .jpg with non-image bytes (magic-byte check)
  const spoofed = new FormData();
  spoofed.append("cover", new Blob([Buffer.from("not-really-a-jpeg-image")], { type: "image/jpeg" }), "fake.jpg");
  const spoofedRes = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: spoofed
  });
  assert.equal(spoofedRes.status, 400);

  // 4. Reject image > 5 MB
  const tooBig = new FormData();
  tooBig.append("cover", new Blob([makePngBuffer(5 * 1024 * 1024 + 1024)], { type: "image/png" }), "huge.png");
  const bigRes = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: tooBig
  });
  assert.equal(bigRes.status, 400);
  const bigData = await bigRes.json();
  assert.match(bigData.error, /5 MB/i);

  // 5. Missing Cloudinary env vars returns 503 with clear error
  const validFd = new FormData();
  validFd.append("cover", new Blob([makePngBuffer()], { type: "image/png" }), "cover.png");
  const noCfgRes = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: validFd
  });
  assert.equal(noCfgRes.status, 503);
  assert.match((await noCfgRes.json()).error, /CLOUDINARY_CLOUD_NAME/);
});

test("Cloudinary cover upload/replace/delete and sample upload/replace/reorder/delete", async t => {
  let uploadCounter = 0;
  const destroyedIds = [];
  const mockCloudinary = {
    async uploadBuffer(buffer, { folder }) {
      uploadCounter += 1;
      const pid = `${folder}/img_${uploadCounter}`;
      return {
        url: `https://res.cloudinary.com/demo/image/upload/v1/${pid}.png`,
        public_id: pid
      };
    },
    async destroyImage(publicId) {
      destroyedIds.push(publicId);
      return true;
    }
  };

  const { server, base } = await startTestServer({ mockCloudinary });
  t.after(() => server.close());

  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME || "admin",
      password: process.env.ADMIN_PASSWORD || "yali-admin-2026"
    })
  });
  const cookie = loginRes.headers.get("set-cookie").split(";")[0];

  // 1. Upload cover -> saves Cloudinary URL in SQLite and shows in /api/catalog
  const fd1 = new FormData();
  fd1.append("cover", new Blob([makePngBuffer()], { type: "image/png" }), "cover1.png");
  const up1 = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: fd1
  });
  assert.equal(up1.status, 200);
  const b1 = (await up1.json()).book;
  assert.match(b1.cover_url, /^https:\/\/res\.cloudinary\.com\//);
  const firstCoverPid = b1.cover_public_id;
  assert.ok(firstCoverPid);

  // 2. Replace cover -> destroys first Cloudinary public_id and updates URL
  const fd2 = new FormData();
  fd2.append("cover", new Blob([makeJpegBuffer()], { type: "image/jpeg" }), "cover2.jpg");
  const up2 = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: fd2
  });
  assert.equal(up2.status, 200);
  const b2 = (await up2.json()).book;
  assert.notEqual(b2.cover_url, b1.cover_url);
  assert.ok(destroyedIds.includes(firstCoverPid));

  // Verify storefront /api/catalog immediately returns new cover URL
  const cat1 = await (await fetch(`${base}/api/catalog`)).json();
  assert.equal(cat1.books.find(x => x.id === "yali-01").cover_url, b2.cover_url);

  // 3. Delete cover -> destroys current Cloudinary public_id and clears cover_url
  const delCov = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(delCov.status, 200);
  const bDel = (await delCov.json()).book;
  assert.equal(bDel.cover_url, "");
  assert.ok(destroyedIds.includes(b2.cover_public_id));

  // 4. Upload multiple sample pages while preserving existing 3 seeded sample pages
  const initialSamplesCount = bDel.sample_pages.length;
  assert.equal(initialSamplesCount, 3);
  const multiFd = new FormData();
  multiFd.append("samples", new Blob([makePngBuffer()], { type: "image/png" }), "s1.png");
  multiFd.append("samples", new Blob([makeJpegBuffer()], { type: "image/jpeg" }), "s2.jpg");
  const multiRes = await fetch(`${base}/api/admin/books/yali-01/samples`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: multiFd
  });
  assert.equal(multiRes.status, 201);
  const afterMulti = (await multiRes.json()).book;
  assert.equal(afterMulti.sample_pages.length, initialSamplesCount + 2);
  assert.match(afterMulti.sample_pages[3].img, /^https:\/\/res\.cloudinary\.com\//);
  assert.match(afterMulti.sample_pages[4].img, /^https:\/\/res\.cloudinary\.com\//);

  // 5. Replace sample page #3 (first newly uploaded sample)
  const oldSamplePid = afterMulti.sample_pages[3].public_id;
  const repFd = new FormData();
  repFd.append("sample", new Blob([makePngBuffer()], { type: "image/png" }), "replaced.png");
  const repRes = await fetch(`${base}/api/admin/books/yali-01/samples/3`, {
    method: "PUT",
    headers: { Cookie: cookie },
    body: repFd
  });
  assert.equal(repRes.status, 200);
  const afterRep = (await repRes.json()).book;
  assert.ok(destroyedIds.includes(oldSamplePid));
  assert.notEqual(afterRep.sample_pages[3].img, afterMulti.sample_pages[3].img);

  // 6. Reorder sample pages (move last page to front) & reject invalid permutation
  const badOrderRes = await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ order: [0, 0, 1, 2, 3] })
  });
  assert.equal(badOrderRes.status, 400);

  const reordRes = await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ order: [4, 0, 1, 2, 3] })
  });
  assert.equal(reordRes.status, 200);
  const afterReord = (await reordRes.json()).book;
  assert.equal(afterReord.sample_pages[0].img, afterRep.sample_pages[4].img);

  // 7. Delete moved sample page #0 (was uploaded sample #4)
  const pidToDel = afterReord.sample_pages[0].public_id;
  const delSampleRes = await fetch(`${base}/api/admin/books/yali-01/samples/0`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(delSampleRes.status, 200);
  const afterDelSample = (await delSampleRes.json()).book;
  assert.equal(afterDelSample.sample_pages.length, initialSamplesCount + 1);
  assert.ok(destroyedIds.includes(pidToDel));
});
