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

async function runCheckoutJourney({ viewport, name, phone, address, pincode, blockPopup }) {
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

    // Stub window.open before page loads so we capture the exact WhatsApp URL without leaving the page
    await page.addInitScript(shouldBlock => {
      window.__waOpenedUrls = [];
      window.open = url => {
        window.__waOpenedUrls.push(String(url));
        return shouldBlock ? null : { closed: false };
      };
    }, blockPopup);

    // 1. Open storefront
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForSelector(".book-card");

    // Verify no horizontal overflow on this viewport
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `Unexpected horizontal overflow on ${viewport.width}x${viewport.height}`);

    // 2 & 3. Select a physical comic book and add to cart
    await page.click('[data-add="yali-01"]');
    await page.waitForSelector("#drawer.show");

    // Increase quantity of yali-01 to 2 (2 * 149 = 298 + 40 shipping = 338)
    await page.click('[data-inc="yali-01"]');
    const cartSub = await page.textContent("#subtotal");
    assert.equal(cartSub.trim(), "₹338");

    // 4 & 5. Proceed to checkout and review quantities, subtotal, and shipping
    await page.click("#checkout-open");
    await page.waitForSelector("#checkout-modal.show");

    const summaryText = await page.textContent("#checkout-summary");
    assert.match(summaryText, /யாளியின் யுகம் × 2/);
    assert.match(summaryText, /₹298/);
    assert.match(summaryText, /₹40/);
    assert.match(summaryText, /₹338/);

    // Verify COD and UPI payment preference options are removed
    const paymentSelectCount = await page.locator('#checkout-form select[name="payment"]').count();
    assert.equal(paymentSelectCount, 0, "Payment preference selector should not exist");

    await page.fill('#checkout-form input[name="customer"]', name);
    await page.fill('#checkout-form input[name="phone"]', phone);
    await page.fill('#checkout-form textarea[name="address"]', address);
    await page.fill('#checkout-form input[name="pincode"]', pincode);

    // 6. Submit order request (simulate rapid double-click to verify duplicate-submission guard)
    const submitBtn = page.locator("#checkout-submit");
    await submitBtn.dblclick();

    // 7 & 8. Confirmation modal opens with unique order ref & order details
    await page.waitForSelector("#success-modal.show");
    const orderRef = (await page.textContent("#order-ref-badge")).trim();
    assert.match(orderRef, /^YALI-\d{8}-[0-9A-F]{6}$/);

    const statusNote = (await page.textContent("#order-status-note")).trim();
    assert.match(statusNote, /Awaiting/i);

    const receiptText = await page.textContent("#receipt-box");
    assert.match(receiptText, new RegExp(name));
    assert.match(receiptText, new RegExp(phone));
    assert.match(receiptText, /யாளியின் யுகம் × 2/);
    assert.match(receiptText, /₹338/);

    // Verify only 1 order was recorded in SQLite and stock dropped from 30 -> 28
    const orderCount = app.locals.db.prepare("SELECT COUNT(*) AS c FROM orders").get().c;
    assert.equal(orderCount, 1);
    const yali1Stock = app.locals.db.prepare("SELECT stock FROM books WHERE id = 'yali-01'").get().stock;
    assert.equal(yali1Stock, 28);

    // 9 & 10. Click WhatsApp button and verify URL + payload + fallback behavior
    const waHref = await page.getAttribute("#order-wa", "href");
    assert.ok(waHref.startsWith("https://wa.me/918220193588?text="), `Unexpected WhatsApp link: ${waHref}`);

    const decoded = decodeURIComponent(waHref.split("?text=")[1]);
    assert.ok(decoded.includes(orderRef), "WhatsApp message must include order reference");
    assert.ok(decoded.includes(name), "WhatsApp message must include customer name");
    assert.ok(decoded.includes(phone), "WhatsApp message must include phone number");
    assert.ok(decoded.includes(address), "WhatsApp message must include delivery address");
    assert.ok(decoded.includes("யாளியின் யுகம் × 2"), "WhatsApp message must include book title & quantity");
    assert.ok(decoded.includes("₹338"), "WhatsApp message must include total amount");

    await page.click("#order-wa");
    const openedUrls = await page.evaluate(() => window.__waOpenedUrls);
    assert.equal(openedUrls.length, 1);
    assert.equal(openedUrls[0], waHref);

    if (blockPopup) {
      await page.waitForSelector("#wa-fallback:not([hidden])");
      const fallbackMsg = await page.textContent("#wa-fallback-msg");
      assert.match(fallbackMsg, /Could not open WhatsApp/i);
      const fallbackVal = await page.inputValue("#wa-fallback-text");
      assert.ok(fallbackVal.includes(orderRef));
    } else {
      const isHidden = await page.getAttribute("#wa-fallback", "hidden");
      assert.notEqual(isHidden, null);
    }

    // Order MUST remain AWAITING_CONFIRMATION and NOT marked PAID just because WhatsApp opened
    const dbOrder = app.locals.db.prepare("SELECT payment_method, payment_status, order_status FROM orders WHERE order_ref = ?").get(orderRef);
    assert.equal(dbOrder.payment_method, "WHATSAPP");
    assert.equal(dbOrder.payment_status, "AWAITING_CONFIRMATION");
    assert.equal(dbOrder.order_status, "PLACED");

    // Verify customer order tracking works immediately (open hamburger menu on mobile)
    await page.click("#success-close");
    if (await page.isVisible(".hamb")) {
      await page.click(".hamb");
    }
    await page.click("#track-open");
    await page.waitForSelector("#track-modal.show");
    await page.fill('#track-form input[name="ref"]', orderRef);
    await page.fill('#track-form input[name="phone"]', phone.slice(-4));
    await page.click('#track-form button[type="submit"], #track-form button');
    await page.waitForSelector("#track-result:not([hidden])");
    const trackText = await page.textContent("#track-result");
    assert.match(trackText, new RegExp(orderRef));
    assert.match(trackText, /Awaiting/i);
    await page.click("#track-close");

    // Verify 14-page Types of Yalis guide opens in the preview reader
    await page.click("#open-types-guide");
    await page.waitForSelector("#preview-modal.show");
    const counter = await page.textContent("#preview-counter");
    assert.equal(counter.trim(), "1 / 14");
    await page.click("#preview-close");

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  } finally {
    await browser.close();
    server.close();
  }
}

test("E2E WhatsApp ordering flow on Desktop (1280x800)", async () => {
  await runCheckoutJourney({
    viewport: { width: 1280, height: 800 },
    name: "Karthik Raja",
    phone: "9876543210",
    address: "24 West Masi Street, Madurai",
    pincode: "625001",
    blockPopup: false
  });
});

test("E2E WhatsApp ordering flow & fallback on Mobile (390x844)", async () => {
  await runCheckoutJourney({
    viewport: { width: 390, height: 844 },
    name: "Divya Bharathi",
    phone: "9123456780",
    address: "8 Gandhi Road, Thanjavur",
    pincode: "613001",
    blockPopup: true
  });
});

test("E2E Admin Book Image Management: preview before save, upload cover & samples, reorder, and reflect on storefront", async () => {
  const executablePath = findBrowserPath();
  assert.ok(executablePath, "Chrome or Edge executable must exist for E2E test");

  let uploadCount = 0;
  const mockCloudinary = {
    async uploadBuffer(buf, { folder }) {
      uploadCount += 1;
      const pid = `${folder}/e2e_${uploadCount}`;
      // Return a tiny valid PNG data URI or Cloudinary-shaped URL? Use a real image served or res.cloudinary.com URL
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
    await page.click('.tab[data-tab="books"]');
    await page.waitForSelector('.book-row[data-book-id="divine-doctor"]');

    // Create a valid 1x1 PNG buffer
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );

    const bookRow = page.locator('.book-row[data-book-id="divine-doctor"]');

    // 1. Select cover image and verify Preview Before Saving appears
    await bookRow.locator(".cover-file-input").setInputFiles({
      name: "new-cover.png",
      mimeType: "image/png",
      buffer: png1x1
    });
    await bookRow.locator(".cover-pending:not([hidden])").waitFor();
    const coverPreviewSrc = await bookRow.locator(".cover-pending img").getAttribute("src");
    assert.ok(coverPreviewSrc.startsWith("blob:"), "Cover preview must show before saving");

    await bookRow.locator(".cover-upload-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.book-row[data-book-id="divine-doctor"] .book-cover-thumb');
      return el && el.getAttribute("src")?.includes("res.cloudinary.com");
    });

    // 2. Select 2 sample images and verify Multi-Preview Before Saving appears
    await bookRow.locator(".samples-file-input").setInputFiles([
      { name: "page-a.png", mimeType: "image/png", buffer: png1x1 },
      { name: "page-b.png", mimeType: "image/png", buffer: png1x1 }
    ]);
    await bookRow.locator(".samples-pending:not([hidden])").waitFor();
    assert.equal(await bookRow.locator(".samples-pending .pending-item").count(), 2);

    await bookRow.locator(".samples-upload-btn").click();
    await page.waitForFunction(() => {
      return document.querySelectorAll('.book-row[data-book-id="divine-doctor"] .sample-card').length === 3;
    });

    // 3. Reorder sample page #2 up to #1
    const secondImgBefore = await bookRow.locator('.sample-card[data-sample-idx="1"] img').getAttribute("src");
    await bookRow.locator('.sample-card[data-sample-idx="1"] .sample-up').click();
    await page.waitForFunction(expected => {
      const first = document.querySelector('.book-row[data-book-id="divine-doctor"] .sample-card[data-sample-idx="0"] img');
      return first && first.getAttribute("src") === expected;
    }, secondImgBefore);

    // 4. Verify updated Cloudinary cover & reordered sample pages appear on public storefront
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForSelector('.book-card');
    const storeCover = await page.locator('[data-detail="divine-doctor"] img').getAttribute("src");
    assert.ok(storeCover.includes("res.cloudinary.com"), "Storefront must show updated Cloudinary cover");

    await page.click('[data-preview="divine-doctor"]');
    await page.waitForSelector("#preview-modal.show");
    assert.equal((await page.textContent("#preview-counter")).trim(), "1 / 3");
    assert.equal(await page.getAttribute("#preview-img", "src"), secondImgBefore);
  } finally {
    await browser.close();
    server.close();
  }
});
