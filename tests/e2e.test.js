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
