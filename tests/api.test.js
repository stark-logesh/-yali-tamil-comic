const test = require("node:test");
const assert = require("node:assert/strict");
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

test("Storefront catalog, healthcheck, security whitelist, and removed website ordering endpoints", async t => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());

  const healthRes = await fetch(`${base}/healthz`);
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).ok, true);

  for (const sensitive of ["/.env", "/server.js", "/db.js", "/data/yali.db"]) {
    const r = await fetch(base + sensitive);
    assert.equal(r.status, 404, `Expected 404 for ${sensitive}`);
  }

  // Website ordering & order tracking endpoints must not exist
  assert.equal((await fetch(`${base}/api/orders`, { method: "POST" })).status, 404);
  assert.equal((await fetch(`${base}/api/orders/track?ref=X&phone=1234`)).status, 404);
  assert.equal((await fetch(`${base}/api/admin/orders/1`, { method: "PATCH" })).status, 404);

  // Catalog returns all 7 books and bundle intact
  const catRes = await fetch(`${base}/api/catalog`);
  assert.equal(catRes.status, 200);
  const cat = await catRes.json();
  assert.equal(cat.books.length, 7);
  assert.equal(cat.bundles.length, 1);
  assert.equal(cat.books.find(b => b.id === "yali-01").price, 149);
  assert.equal(cat.books.find(b => b.id === "yali-02").price, 169);
  assert.equal(cat.books.find(b => b.id === "karuvatha").price, 179);
  assert.equal(cat.books.find(b => b.id === "karuvatha").sample_pages.length, 4);
  assert.equal(cat.books.find(b => b.id === "divine-doctor").price, 199);
  assert.equal(cat.books.find(b => b.id === "divine-doctor").sample_pages.length, 4);
  assert.equal(cat.books.find(b => b.id === "yali-03").coming_soon, true);
  assert.equal(cat.books.find(b => b.id === "joan").price, 199);
  assert.equal(cat.books.find(b => b.id === "joan").sample_pages.length, 4);
  assert.equal(cat.books.find(b => b.id === "queenofmadurai").price, 249);
  assert.equal(cat.books.find(b => b.id === "queenofmadurai").sample_pages.length, 3);
});

test("Admin auth, Books & Stock management, book delete, and Customer Enquiries (no Orders)", async t => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());

  assert.equal((await fetch(`${base}/api/admin/dashboard`)).status, 401);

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
  assert.equal(dash.orders, undefined);
  assert.equal(dash.stats.totalBooks, 7);
  assert.equal(dash.inquiries.length, 1);

  // Update book stock & price
  const updRes = await fetch(`${base}/api/admin/books/karuvatha`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ price: 185, stock: 19, isbn: "978-93-346-7552-8", active: true })
  });
  assert.equal(updRes.status, 200);
  const updData = await updRes.json();
  assert.equal(updData.book.price, 185);
  assert.equal(updData.book.stock, 19);

  // Mark inquiry replied
  const repInq = await fetch(`${base}/api/admin/inquiries/${dash.inquiries[0].id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ status: "REPLIED" })
  });
  assert.equal(repInq.status, 200);

  // Delete book
  assert.equal((await fetch(`${base}/api/admin/books/divine-doctor`, { method: "DELETE" })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/nonexistent`, { method: "DELETE", headers: { Cookie: cookie } })).status, 404);
  const delRes = await fetch(`${base}/api/admin/books/divine-doctor`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(delRes.status, 200);
  const catAfterDel = await (await fetch(`${base}/api/catalog`)).json();
  assert.equal(catAfterDel.books.length, 6);
  assert.equal(catAfterDel.bundles.length, 0);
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

  const fdUnauth = new FormData();
  fdUnauth.append("cover", new Blob([makePngBuffer()], { type: "image/png" }), "cover.png");
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "POST", body: fdUnauth })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "DELETE" })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples`, { method: "POST", body: fdUnauth })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: [0, 1, 2] }) })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples/0`, { method: "DELETE" })).status, 401);

  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME || "admin",
      password: process.env.ADMIN_PASSWORD || "yali-admin-2026"
    })
  });
  const cookie = loginRes.headers.get("set-cookie").split(";")[0];

  const badExt = new FormData();
  badExt.append("cover", new Blob([Buffer.from("hello")], { type: "text/plain" }), "note.txt");
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "POST", headers: { Cookie: cookie }, body: badExt })).status, 400);

  const spoofed = new FormData();
  spoofed.append("cover", new Blob([Buffer.from("not-really-a-jpeg-image")], { type: "image/jpeg" }), "fake.jpg");
  assert.equal((await fetch(`${base}/api/admin/books/yali-01/cover`, { method: "POST", headers: { Cookie: cookie }, body: spoofed })).status, 400);

  const tooBig = new FormData();
  tooBig.append("cover", new Blob([makePngBuffer(5 * 1024 * 1024 + 1024)], { type: "image/png" }), "huge.png");
  const bigRes = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: tooBig
  });
  assert.equal(bigRes.status, 400);
  assert.match((await bigRes.json()).error, /5 MB/i);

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

  const cat1 = await (await fetch(`${base}/api/catalog`)).json();
  assert.equal(cat1.books.find(x => x.id === "yali-01").cover_url, b2.cover_url);

  const delCov = await fetch(`${base}/api/admin/books/yali-01/cover`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(delCov.status, 200);
  const bDel = (await delCov.json()).book;
  assert.equal(bDel.cover_url, "");
  assert.ok(destroyedIds.includes(b2.cover_public_id));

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

  assert.equal((await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ order: [0, 0, 1, 2, 3] })
  })).status, 400);

  const reordRes = await fetch(`${base}/api/admin/books/yali-01/samples/reorder`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ order: [4, 0, 1, 2, 3] })
  });
  assert.equal(reordRes.status, 200);
  const afterReord = (await reordRes.json()).book;
  assert.equal(afterReord.sample_pages[0].img, afterRep.sample_pages[4].img);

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

test("Admin credentials stay synced when ADMIN_PASSWORD changes on existing DB", async t => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yali-admin-sync-"));
  const dbPath = path.join(tmpDir, "test.db");
  const prevUser = process.env.ADMIN_USERNAME;
  const prevPass = process.env.ADMIN_PASSWORD;

  let s1 = null;
  let firstApp = null;
  let s2 = null;
  let secondApp = null;

  t.after(async () => {
    if (s1) {
      s1.closeAllConnections?.();
      await new Promise(resolve => s1.close(resolve));
    }
    firstApp?.locals?.db?.close?.();
    if (s2) {
      s2.closeAllConnections?.();
      await new Promise(resolve => s2.close(resolve));
    }
    secondApp?.locals?.db?.close?.();
    if (prevUser === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = prevUser;
    if (prevPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevPass;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  process.env.ADMIN_USERNAME = "admin";
  process.env.ADMIN_PASSWORD = "initial-password-1";
  firstApp = createApp({ dbPath });
  s1 = await new Promise(resolve => {
    const s = firstApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const b1 = `http://127.0.0.1:${s1.address().port}`;
  const r1 = await fetch(`${b1}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "initial-password-1" })
  });
  assert.equal(r1.status, 200);
  s1.closeAllConnections?.();
  await new Promise(resolve => s1.close(resolve));
  s1 = null;
  firstApp.locals.db.close();
  firstApp = null;

  process.env.ADMIN_PASSWORD = "updated-password-2";
  secondApp = createApp({ dbPath });
  s2 = await new Promise(resolve => {
    const s = secondApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const b2 = `http://127.0.0.1:${s2.address().port}`;

  const oldRes = await fetch(`${b2}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "initial-password-1" })
  });
  assert.equal(oldRes.status, 401);

  const newRes = await fetch(`${b2}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "updated-password-2" })
  });
  assert.equal(newRes.status, 200);
});

test("Local .env populates empty Cloudinary env vars and initializes cloudinary.config", async t => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { v2: cloudinary } = require("cloudinary");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yali-env-cloud-"));
  const envFile = path.join(tmpDir, ".env");

  const prev = {
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET
  };

  let server = null;
  let app = null;

  t.after(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
    app?.locals?.db?.close?.();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  process.env.CLOUDINARY_CLOUD_NAME = "";
  process.env.CLOUDINARY_API_KEY = "";
  process.env.CLOUDINARY_API_SECRET = "";
  fs.writeFileSync(
    envFile,
    [
      'CLOUDINARY_CLOUD_NAME="demo-cloud"',
      "CLOUDINARY_API_KEY=1234567890",
      "CLOUDINARY_API_SECRET=test-secret-value"
    ].join("\n"),
    "utf8"
  );

  app = createApp({ dbPath: ":memory:", envPath: envFile });
  server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const cfg = cloudinary.config();
  assert.equal(Boolean(cfg.cloud_name && cfg.api_key && cfg.api_secret), true);
  assert.equal(cfg.secure, true);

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

  const dash = await (await fetch(`${base}/api/admin/dashboard`, { headers: { Cookie: cookie } })).json();
  assert.equal(dash.cloudinaryConfigured, true);
});
