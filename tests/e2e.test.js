const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright-core");
const { createApp } = require("../server");

function findBrowserPath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function runWhatsAppStorefrontJourney(viewport) {
  const executablePath = findBrowserPath();
  assert.ok(executablePath, "Chrome or Edge executable must exist for E2E test");

  const app = createApp({ dbPath: ":memory:" });
  const server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath, headless: true });

  try {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", err => pageErrors.push(err.message));

    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForSelector(".book-card");

    // 1. No horizontal overflow on this viewport
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `Unexpected horizontal overflow on ${viewport.width}x${viewport.height}`);

    // 2. Cart, checkout, order tracking, and Section 03 (The Artwork) must be completely removed
    for (const removedSelector of [
      "#cart-open", "#drawer", "#checkout-modal", "#track-modal",
      "#track-open", "#gallery", "#art-modal", 'a[href="#gallery"]'
    ]) {
      assert.equal(await page.locator(removedSelector).count(), 0, `${removedSelector} should not exist`);
    }

    // 3. Every book card (all 7) has an "Order via WhatsApp" button pointing to +91 82201 93588
    const cards = page.locator(".book-card");
    assert.equal(await cards.count(), 7);
    for (let i = 0; i < 7; i++) {
      const waBtn = cards.nth(i).locator("a.book-wa-btn");
      assert.equal(await waBtn.count(), 1);
      const btnText = (await waBtn.textContent()).trim();
      assert.match(btnText, /Order via WhatsApp/i);
      const href = await waBtn.getAttribute("href");
      assert.ok(href.startsWith("https://wa.me/918220193588?text="), `Invalid WhatsApp link on card ${i}: ${href}`);
      const decoded = decodeURIComponent(href.split("?text=")[1]);
      assert.match(decoded, /Book:/);
      assert.match(decoded, /Price: ₹/);
      assert.match(decoded, /Quantity: 1/);
    }

    // 4. Increment quantity for yali-01 to 3 and confirm WhatsApp href updates dynamically
    await page.click('[data-qty-inc="yali-01"]');
    await page.click('[data-qty-inc="yali-01"]');
    const yali1Href = await page.locator('.book-card[data-book-id="yali-01"] a.book-wa-btn').getAttribute("href");
    const yali1Decoded = decodeURIComponent(yali1Href.split("?text=")[1]);
    assert.ok(yali1Decoded.includes("யாளியின் யுகம்"));
    assert.ok(yali1Decoded.includes("Price: ₹149"));
    assert.ok(yali1Decoded.includes("Quantity: 3"));
    assert.ok(yali1Decoded.includes("Total: ₹447"));

    // 5. Bundle WhatsApp button check
    const bundleHref = await page.locator("#bundle-wa-btn").getAttribute("href");
    assert.ok(bundleHref.startsWith("https://wa.me/918220193588?text="));

    // 6. Book Details modal also has quantity picker + Order via WhatsApp
    await page.click('[data-detail="karuvatha"]');
    await page.waitForSelector("#details-modal.show");
    await page.click("#detail-qty-inc");
    const detailHref = await page.locator("#detail-wa").getAttribute("href");
    const detailDecoded = decodeURIComponent(detailHref.split("?text=")[1]);
    assert.ok(detailDecoded.includes("KARUVATHA"));
    assert.ok(detailDecoded.includes("Price: ₹179"));
    assert.ok(detailDecoded.includes("Quantity: 2"));
    assert.ok(detailDecoded.includes("Total: ₹358"));

    // 7. Sample page preview reader still works from Details modal
    await page.click("#detail-preview");
    await page.waitForSelector("#preview-modal.show");
    assert.equal((await page.textContent("#preview-counter")).trim(), "1 / 4");
    await page.click("#preview-close");

    // 8. Customer Enquiry form saves to SQLite
    await page.fill('#contact-form input[name="name"]', "Anitha");
    await page.fill('#contact-form input[name="email"]', "anitha@example.com");
    await page.fill('#contact-form textarea[name="message"]', "Bulk school order enquiry");
    await page.click("#contact-submit");
    await page.waitForSelector("#inquiry-feedback:not([hidden])");
    assert.equal(app.locals.db.prepare("SELECT COUNT(*) c FROM inquiries").get().c, 1);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  } finally {
    await browser.close();
    server.close();
  }
}

test("E2E WhatsApp-only storefront on Desktop (1280x800)", async () => {
  await runWhatsAppStorefrontJourney({ width: 1280, height: 800 });
});

test("E2E WhatsApp-only storefront on Mobile (390x844)", async () => {
  await runWhatsAppStorefrontJourney({ width: 390, height: 844 });
});

test("E2E Admin (no Orders tab) & Cloudinary Book Image Management", async () => {
  const executablePath = findBrowserPath();
  assert.ok(executablePath, "Chrome or Edge executable must exist for E2E test");

  let uploadCount = 0;
  const mockCloudinary = {
    async uploadBuffer(buf, { folder }) {
      uploadCount += 1;
      const pid = `${folder}/e2e_${uploadCount}`;
      return {
        url: `https://res.cloudinary.com/yali-test/image/upload/v1/${pid}.png`,
        public_id: pid
      };
    },
    async destroyImage() {
      return true;
    }
  };

  const app = createApp({ dbPath: ":memory:", mockCloudinary });
  const server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath, headless: true });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on("dialog", d => d.accept());

    await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
    await page.fill('#login-form input[name="username"]', process.env.ADMIN_USERNAME || "admin");
    await page.fill('#login-form input[name="password"]', process.env.ADMIN_PASSWORD || "yali-admin-2026");
    await page.click('#login-form button[type="submit"], #login-form button');

    await page.waitForSelector("#dashboard-view:not([hidden])");

    // Orders tab must not exist; Books & Stock is visible by default
    assert.equal(await page.locator('[data-tab="orders"], #tab-orders').count(), 0);
    await page.waitForSelector('.book-row[data-book-id="divine-doctor"]');

    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );

    const bookRow = page.locator('.book-row[data-book-id="divine-doctor"]');

    // Cover preview before save + upload
    await bookRow.locator(".cover-file-input").setInputFiles({
      name: "new-cover.png",
      mimeType: "image/png",
      buffer: png1x1
    });
    await bookRow.locator(".cover-pending:not([hidden])").waitFor();
    await bookRow.locator(".cover-upload-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.book-row[data-book-id="divine-doctor"] .book-cover-thumb');
      return el && el.getAttribute("src")?.includes("res.cloudinary.com");
    });

    // Multi-sample preview before save + upload + reorder
    await bookRow.locator(".samples-file-input").setInputFiles([
      { name: "page-a.png", mimeType: "image/png", buffer: png1x1 },
      { name: "page-b.png", mimeType: "image/png", buffer: png1x1 }
    ]);
    await bookRow.locator(".samples-pending:not([hidden])").waitFor();
    assert.equal(await bookRow.locator(".samples-pending .pending-item").count(), 2);
    await bookRow.locator(".samples-upload-btn").click();
    await page.waitForFunction(() => {
      return document.querySelectorAll('.book-row[data-book-id="divine-doctor"] .sample-card').length === 6;
    });

    const secondImgBefore = await bookRow.locator('.sample-card[data-sample-idx="1"] img').getAttribute("src");
    await bookRow.locator('.sample-card[data-sample-idx="1"] .sample-up').click();
    await page.waitForFunction(expected => {
      const first = document.querySelector('.book-row[data-book-id="divine-doctor"] .sample-card[data-sample-idx="0"] img');
      return first && first.getAttribute("src") === expected;
    }, secondImgBefore);

    // Verify Customer Enquiries tab works
    await page.click('.tab[data-tab="inquiries"]');
    await page.waitForSelector("#tab-inquiries:not([hidden])");

    // Verify updated cover & sample pages reflect on storefront
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".book-card");
    const storeCover = await page.locator('[data-detail="divine-doctor"] img').getAttribute("src");
    assert.ok(storeCover.includes("res.cloudinary.com"));

    await page.click('[data-preview="divine-doctor"]');
    await page.waitForSelector("#preview-modal.show");
    assert.equal((await page.textContent("#preview-counter")).trim(), "1 / 6");
    assert.equal(await page.getAttribute("#preview-img", "src"), secondImgBefore);
  } finally {
    await browser.close();
    server.close();
  }
});
