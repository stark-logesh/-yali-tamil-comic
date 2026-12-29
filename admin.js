const $ = s => document.querySelector(s);

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_EXT_RE = /\.(jpe?g|png|webp)$/i;

let state = {
  orders: [],
  books: [],
  inquiries: [],
  stats: {},
  cloudinaryConfigured: false
};

function money(n) {
  return "₹" + Number(n || 0).toLocaleString("en-IN");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function validateClientImage(file) {
  if (!file) return "No file selected.";
  const extOk = ALLOWED_EXT_RE.test(file.name || "");
  const mimeOk = !file.type || ALLOWED_MIME_TYPES.has(file.type.toLowerCase());
  if (!extOk || !mimeOk) {
    return `"${file.name}": Unsupported format. Only JPG, JPEG, PNG, and WEBP are allowed.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `"${file.name}" (${formatBytes(file.size)}) exceeds the 5 MB limit.`;
  }
  return null;
}

function uploadWithProgress(method, url, formData, progressBox, errBox) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    const bar = progressBox.querySelector(".upload-track span");
    const label = progressBox.querySelector(".upload-label");

    errBox.hidden = true;
    progressBox.hidden = false;
    if (bar) bar.style.width = "0%";
    if (label) label.textContent = "Uploading image(s)... 0%";

    xhr.upload.onprogress = evt => {
      if (!evt.lengthComputable) return;
      const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
      if (bar) bar.style.width = `${pct}%`;
      if (label) {
        label.textContent = pct < 100 ? `Uploading... ${pct}%` : "Saving to Cloudinary...";
      }
    };

    xhr.onload = () => {
      progressBox.hidden = true;
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        const msg = data.error || `Upload failed (HTTP ${xhr.status})`;
        errBox.textContent = msg;
        errBox.hidden = false;
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => {
      progressBox.hidden = true;
      const msg = "Network error while uploading image.";
      errBox.textContent = msg;
      errBox.hidden = false;
      reject(new Error(msg));
    };

    xhr.send(formData);
  });
}

async function checkSession() {
  try {
    const res = await fetch("/api/admin/me");
    if (res.ok) {
      showDashboard();
      await loadDashboard();
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
}

function showLogin() {
  $("#login-view").hidden = false;
  $("#dashboard-view").hidden = true;
  $("#refresh-btn").hidden = true;
  $("#logout-btn").hidden = true;
}

function showDashboard() {
  $("#login-view").hidden = true;
  $("#dashboard-view").hidden = false;
  $("#refresh-btn").hidden = false;
  $("#logout-btn").hidden = false;
}

async function loadDashboard() {
  const res = await fetch("/api/admin/dashboard");
  if (res.status === 401) return showLogin();
  state = await res.json();
  renderKPIs();
  renderOrders();
  renderBooks();
  renderInquiries();
}

function renderKPIs() {
  const s = state.stats || {};
  $("#kpi-grid").innerHTML = `
    <div class="kpi"><small>TOTAL ORDERS</small><b>${s.totalOrders || 0}</b></div>
    <div class="kpi"><small>PENDING FULFILLMENT</small><b>${s.pendingOrders || 0}</b></div>
    <div class="kpi"><small>GROSS ORDER VALUE</small><b>${money(s.grossRevenue)}</b></div>
    <div class="kpi"><small>CONFIRMED PAID</small><b>${money(s.paidRevenue)}</b></div>
    <div class="kpi"><small>LOW STOCK BOOKS</small><b>${s.lowStockCount || 0}</b></div>
    <div class="kpi"><small>NEW ENQUIRIES</small><b>${s.newInquiries || 0}</b></div>
  `;
}

function renderOrders() {
  const q = ($("#order-search").value || "").trim().toLowerCase();
  const statusFilter = $("#order-filter").value;
  const filtered = (state.orders || []).filter(o => {
    if (statusFilter !== "ALL" && o.order_status !== statusFilter) return false;
    if (!q) return true;
    return (
      o.order_ref.toLowerCase().includes(q) ||
      o.customer_name.toLowerCase().includes(q) ||
      o.phone.includes(q)
    );
  });

  if (!filtered.length) {
    $("#orders-list").innerHTML = `<div class="order-card">No matching orders found.</div>`;
    return;
  }

  $("#orders-list").innerHTML = filtered.map(o => {
    const itemsStr = (o.items || []).map(it => `${escapeHtml(it.title_ta)} × ${it.qty}`).join(", ");
    const orderStatuses = ["PLACED", "CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED"];
    const basePayStatuses = ["AWAITING_CONFIRMATION", "PAID", "FAILED", "REFUNDED"];
    const payStatuses = basePayStatuses.includes(o.payment_status)
      ? basePayStatuses
      : [o.payment_status, ...basePayStatuses];
    return `
      <div class="order-card" data-order-id="${o.id}">
        <div class="order-head">
          <div>
            <span class="order-ref">${escapeHtml(o.order_ref)}</span>
            <small> · ${escapeHtml(o.created_at)}</small>
          </div>
          <div class="badges">
            <span class="badge ${o.order_status}">${o.order_status}</span>
            <span class="badge ${o.payment_status}">${o.payment_method} · ${o.payment_status}</span>
            <span class="badge">${money(o.total)}</span>
          </div>
        </div>
        <div class="order-body">
          <div class="order-meta">
            <div><b>Customer:</b> ${escapeHtml(o.customer_name)} (${escapeHtml(o.phone)})</div>
            <div><b>Address:</b> ${escapeHtml(o.address)}, PIN ${escapeHtml(o.pincode)}</div>
            <div><b>Items:</b> ${itemsStr}</div>
            <div><b>Totals:</b> Subtotal ${money(o.subtotal)}${o.discount ? ` · Savings −${money(o.discount)}` : ""} · Shipping ${money(o.shipping_fee)} · <b>${money(o.total)}</b></div>
            ${o.razorpay_payment_id ? `<div><b>Razorpay Payment ID:</b> ${escapeHtml(o.razorpay_payment_id)}</div>` : ""}
          </div>
          <div class="order-controls">
            <label>Order Status
              <select class="ord-status">
                ${orderStatuses.map(st => `<option value="${st}" ${o.order_status === st ? "selected" : ""}>${st}</option>`).join("")}
              </select>
            </label>
            <label>Payment Status
              <select class="pay-status">
                ${payStatuses.map(st => `<option value="${st}" ${o.payment_status === st ? "selected" : ""}>${st}</option>`).join("")}
              </select>
            </label>
            <label>Courier Name<input class="ord-courier" value="${escapeHtml(o.courier_name)}" placeholder="India Post / ST Courier"></label>
            <label>Tracking Number<input class="ord-track" value="${escapeHtml(o.tracking_number)}" placeholder="AWB / Consignment #"></label>
            <button type="button" class="btn gold full-span save-order-btn">Save Order Update</button>
          </div>
        </div>
      </div>
    `;
  }).join("");

  document.querySelectorAll(".save-order-btn").forEach(btn => {
    btn.onclick = async () => {
      const card = btn.closest(".order-card");
      const id = card.dataset.orderId;
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const res = await fetch(`/api/admin/orders/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order_status: card.querySelector(".ord-status").value,
            payment_status: card.querySelector(".pay-status").value,
            courier_name: card.querySelector(".ord-courier").value,
            tracking_number: card.querySelector(".ord-track").value
          })
        });
        if (!res.ok) {
          const d = await res.json();
          alert(d.error || "Update failed");
        } else {
          await loadDashboard();
        }
      } finally {
        btn.disabled = false;
      }
    };
  });
}

function renderCloudinaryBanner() {
  const banner = $("#cloudinary-banner");
  if (!banner) return;
  banner.hidden = false;
  if (state.cloudinaryConfigured) {
    banner.className = "cloud-banner ok";
    banner.innerHTML = "✓ <b>Cloudinary Connected:</b> Uploaded covers and sample pages are streamed directly to Cloudinary and saved in SQLite (JPG, JPEG, PNG, WEBP · max 5 MB per image).";
  } else {
    banner.className = "cloud-banner";
    banner.innerHTML = "⚠ <b>Cloudinary not configured:</b> Set <code>CLOUDINARY_CLOUD_NAME</code>, <code>CLOUDINARY_API_KEY</code>, and <code>CLOUDINARY_API_SECRET</code> in your environment variables before uploading new images. Existing local/saved book images continue to work.";
  }
}

function renderBooks() {
  renderCloudinaryBanner();

  $("#books-list").innerHTML = (state.books || []).map(b => {
    const samples = b.sample_pages || [];
    const coverHtml = b.cover_url
      ? `<img class="book-cover-thumb" src="${escapeHtml(b.cover_url)}" alt="${escapeHtml(b.title_en)}">`
      : `<div class="book-cover-thumb">No Cover</div>`;

    const samplesHtml = samples.length
      ? samples.map((sp, idx) => `
          <div class="sample-card" data-sample-idx="${idx}">
            <img src="${escapeHtml(sp.img)}" alt="${escapeHtml(sp.title_en || `Sample ${idx + 1}`)}">
            <div class="sample-card-meta">
              <span>Page #${idx + 1}</span>
              <span>${sp.public_id ? "Cloudinary" : "Local"}</span>
            </div>
            <div class="sample-card-btns">
              <button type="button" class="btn ghost sample-up" ${idx === 0 ? "disabled" : ""} title="Move left / up">↑</button>
              <button type="button" class="btn ghost sample-down" ${idx === samples.length - 1 ? "disabled" : ""} title="Move right / down">↓</button>
              <button type="button" class="btn gold sample-replace-trigger">Replace</button>
              <button type="button" class="btn danger sample-delete-btn">Delete</button>
              <input type="file" class="sample-replace-input" accept=".jpg,.jpeg,.png,.webp" hidden>
            </div>
            <div class="sample-replace-box" hidden></div>
          </div>
        `).join("")
      : `<p class="img-hint">No sample pages yet. Upload JPG, JPEG, PNG, or WEBP images below.</p>`;

    return `
      <div class="book-row" data-book-id="${escapeHtml(b.id)}">
        <div class="book-top">
          ${coverHtml}
          <div>
            <h3 class="book-title">${escapeHtml(b.title_ta)} · ${escapeHtml(b.title_en)}</h3>
            <div class="book-fields">
              <label>Price (₹)<input type="number" min="1" class="bk-price" value="${b.price}"></label>
              <label>Stock<input type="number" min="0" class="bk-stock" value="${b.stock}"></label>
              <label>ISBN<input class="bk-isbn" value="${escapeHtml(b.isbn)}"></label>
              <label class="chk-inline"><input type="checkbox" class="bk-active" ${b.active ? "checked" : ""}> Visible on store</label>
              <button type="button" class="btn gold save-book-btn">Save Book</button>
              <button type="button" class="btn danger delete-book-btn">Delete</button>
            </div>
          </div>
        </div>

        <div class="img-mgmt">
          <div class="img-mgmt-head">
            <h4>Book Image Management</h4>
            <span class="img-hint">JPG / JPEG / PNG / WEBP · Max 5 MB per image</span>
          </div>

          <div class="img-mgmt-grid">
            <!-- Cover Upload / Replace / Delete -->
            <div class="img-box cover-box">
              <h5>Book Cover (${b.cover_public_id ? "Cloudinary" : (b.cover_url ? "Local" : "None")})</h5>
              <input type="file" class="cover-file-input" accept=".jpg,.jpeg,.png,.webp">
              <div class="pending-preview cover-pending" hidden></div>
              <div class="upload-progress cover-progress" hidden>
                <span class="upload-label">Uploading...</span>
                <div class="upload-track"><span></span></div>
              </div>
              <div class="err cover-err" hidden></div>
              <div class="img-actions">
                <button type="button" class="btn gold sm cover-upload-btn" disabled>Upload &amp; Save Cover</button>
                <button type="button" class="btn ghost sm cover-cancel-btn" hidden>Cancel</button>
                <button type="button" class="btn danger sm cover-delete-btn" ${!b.cover_url ? "disabled" : ""}>Delete Cover</button>
              </div>
            </div>

            <!-- Multiple Sample Pages Upload / Preview / Replace / Reorder / Delete -->
            <div class="img-box samples-box">
              <h5>Sample Pages (${samples.length})</h5>
              <div class="sample-list">${samplesHtml}</div>
              <label>Add Multiple Sample Pages
                <input type="file" class="samples-file-input" accept=".jpg,.jpeg,.png,.webp" multiple>
              </label>
              <div class="pending-preview samples-pending" hidden></div>
              <div class="upload-progress samples-progress" hidden>
                <span class="upload-label">Uploading...</span>
                <div class="upload-track"><span></span></div>
              </div>
              <div class="err samples-err" hidden></div>
              <div class="img-actions">
                <button type="button" class="btn gold sm samples-upload-btn" disabled>Upload Sample Pages</button>
                <button type="button" class="btn ghost sm samples-cancel-btn" hidden>Clear Selection</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  bindBookActions();
}

function bindBookActions() {
  document.querySelectorAll(".save-book-btn").forEach(btn => {
    btn.onclick = async () => {
      const row = btn.closest(".book-row");
      const id = row.dataset.bookId;
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const res = await fetch(`/api/admin/books/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            price: Number(row.querySelector(".bk-price").value),
            stock: Number(row.querySelector(".bk-stock").value),
            isbn: row.querySelector(".bk-isbn").value,
            active: row.querySelector(".bk-active").checked
          })
        });
        if (!res.ok) {
          const d = await res.json();
          alert(d.error || "Update failed");
        } else {
          await loadDashboard();
        }
      } finally {
        btn.disabled = false;
      }
    };
  });

  document.querySelectorAll(".delete-book-btn").forEach(btn => {
    btn.onclick = async () => {
      const row = btn.closest(".book-row");
      const id = row.dataset.bookId;
      const title = row.querySelector(".book-title")?.textContent || id;
      if (!confirm(`Delete "${title}" (${id}) from the store? This cannot be undone.`)) return;
      btn.disabled = true;
      btn.textContent = "Deleting...";
      try {
        const res = await fetch(`/api/admin/books/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (!res.ok) {
          const d = await res.json();
          alert(d.error || "Delete failed");
        } else {
          await loadDashboard();
        }
      } finally {
        btn.disabled = false;
      }
    };
  });

  // Per-book Cover & Sample image management bindings
  document.querySelectorAll(".book-row").forEach(row => {
    const bookId = row.dataset.bookId;
    const book = (state.books || []).find(b => b.id === bookId);
    if (!book) return;

    // --- COVER ---
    const coverInput = row.querySelector(".cover-file-input");
    const coverPending = row.querySelector(".cover-pending");
    const coverUploadBtn = row.querySelector(".cover-upload-btn");
    const coverCancelBtn = row.querySelector(".cover-cancel-btn");
    const coverDeleteBtn = row.querySelector(".cover-delete-btn");
    const coverProgress = row.querySelector(".cover-progress");
    const coverErr = row.querySelector(".cover-err");
    let pendingCoverUrl = "";

    function clearCoverSelection() {
      if (pendingCoverUrl) URL.revokeObjectURL(pendingCoverUrl);
      pendingCoverUrl = "";
      coverInput.value = "";
      coverPending.innerHTML = "";
      coverPending.hidden = true;
      coverUploadBtn.disabled = true;
      coverCancelBtn.hidden = true;
    }

    coverInput.onchange = () => {
      coverErr.hidden = true;
      if (pendingCoverUrl) URL.revokeObjectURL(pendingCoverUrl);
      pendingCoverUrl = "";
      const file = coverInput.files?.[0];
      if (!file) return clearCoverSelection();

      const err = validateClientImage(file);
      if (err) {
        clearCoverSelection();
        coverErr.textContent = err;
        coverErr.hidden = false;
        return;
      }

      pendingCoverUrl = URL.createObjectURL(file);
      coverPending.innerHTML = `
        <b>Preview before saving:</b>
        <div class="pending-grid">
          <div class="pending-item">
            <img src="${pendingCoverUrl}" alt="Cover preview">
            <span>${escapeHtml(file.name)} (${formatBytes(file.size)})</span>
          </div>
        </div>
      `;
      coverPending.hidden = false;
      coverUploadBtn.disabled = false;
      coverCancelBtn.hidden = false;
    };

    coverCancelBtn.onclick = () => {
      coverErr.hidden = true;
      clearCoverSelection();
    };

    coverUploadBtn.onclick = async () => {
      const file = coverInput.files?.[0];
      if (!file) return;
      const err = validateClientImage(file);
      if (err) {
        coverErr.textContent = err;
        coverErr.hidden = false;
        return;
      }
      coverUploadBtn.disabled = true;
      coverCancelBtn.hidden = true;
      const fd = new FormData();
      fd.append("cover", file);
      try {
        await uploadWithProgress(
          "POST",
          `/api/admin/books/${encodeURIComponent(bookId)}/cover`,
          fd,
          coverProgress,
          coverErr
        );
        clearCoverSelection();
        await loadDashboard();
      } catch {
        coverUploadBtn.disabled = false;
        coverCancelBtn.hidden = false;
      }
    };

    coverDeleteBtn.onclick = async () => {
      if (!confirm("Delete the current cover image for this book?")) return;
      coverErr.hidden = true;
      coverDeleteBtn.disabled = true;
      try {
        const res = await fetch(`/api/admin/books/${encodeURIComponent(bookId)}/cover`, { method: "DELETE" });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || "Could not delete cover");
        await loadDashboard();
      } catch (err) {
        coverErr.textContent = err.message;
        coverErr.hidden = false;
        coverDeleteBtn.disabled = false;
      }
    };

    // --- MULTI SAMPLE UPLOAD ---
    const samplesInput = row.querySelector(".samples-file-input");
    const samplesPending = row.querySelector(".samples-pending");
    const samplesUploadBtn = row.querySelector(".samples-upload-btn");
    const samplesCancelBtn = row.querySelector(".samples-cancel-btn");
    const samplesProgress = row.querySelector(".samples-progress");
    const samplesErr = row.querySelector(".samples-err");
    let pendingSampleUrls = [];

    function clearSamplesSelection() {
      pendingSampleUrls.forEach(u => URL.revokeObjectURL(u));
      pendingSampleUrls = [];
      samplesInput.value = "";
      samplesPending.innerHTML = "";
      samplesPending.hidden = true;
      samplesUploadBtn.disabled = true;
      samplesCancelBtn.hidden = true;
    }

    samplesInput.onchange = () => {
      samplesErr.hidden = true;
      pendingSampleUrls.forEach(u => URL.revokeObjectURL(u));
      pendingSampleUrls = [];
      const files = Array.from(samplesInput.files || []);
      if (!files.length) return clearSamplesSelection();

      for (const f of files) {
        const err = validateClientImage(f);
        if (err) {
          clearSamplesSelection();
          samplesErr.textContent = err;
          samplesErr.hidden = false;
          return;
        }
      }

      const itemsHtml = files.map(f => {
        const u = URL.createObjectURL(f);
        pendingSampleUrls.push(u);
        return `
          <div class="pending-item">
            <img src="${u}" alt="${escapeHtml(f.name)}">
            <span>${escapeHtml(f.name)} (${formatBytes(f.size)})</span>
          </div>
        `;
      }).join("");

      samplesPending.innerHTML = `
        <b>Preview ${files.length} image(s) before saving:</b>
        <div class="pending-grid">${itemsHtml}</div>
      `;
      samplesPending.hidden = false;
      samplesUploadBtn.disabled = false;
      samplesCancelBtn.hidden = false;
    };

    samplesCancelBtn.onclick = () => {
      samplesErr.hidden = true;
      clearSamplesSelection();
    };

    samplesUploadBtn.onclick = async () => {
      const files = Array.from(samplesInput.files || []);
      if (!files.length) return;
      samplesUploadBtn.disabled = true;
      samplesCancelBtn.hidden = true;
      const fd = new FormData();
      files.forEach(f => fd.append("samples", f));
      try {
        await uploadWithProgress(
          "POST",
          `/api/admin/books/${encodeURIComponent(bookId)}/samples`,
          fd,
          samplesProgress,
          samplesErr
        );
        clearSamplesSelection();
        await loadDashboard();
      } catch {
        samplesUploadBtn.disabled = false;
        samplesCancelBtn.hidden = false;
      }
    };

    // --- SAMPLE REORDER / REPLACE / DELETE ---
    async function reorderSamples(fromIdx, toIdx) {
      const count = (book.sample_pages || []).length;
      if (toIdx < 0 || toIdx >= count) return;
      const order = Array.from({ length: count }, (_, i) => i);
      const [moved] = order.splice(fromIdx, 1);
      order.splice(toIdx, 0, moved);

      samplesErr.hidden = true;
      const res = await fetch(`/api/admin/books/${encodeURIComponent(bookId)}/samples/reorder`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order })
      });
      const d = await res.json();
      if (!res.ok) {
        samplesErr.textContent = d.error || "Could not reorder sample pages";
        samplesErr.hidden = false;
        return;
      }
      await loadDashboard();
    }

    row.querySelectorAll(".sample-card").forEach(card => {
      const idx = Number(card.dataset.sampleIdx);
      const upBtn = card.querySelector(".sample-up");
      const downBtn = card.querySelector(".sample-down");
      const repBtn = card.querySelector(".sample-replace-trigger");
      const repInput = card.querySelector(".sample-replace-input");
      const repBox = card.querySelector(".sample-replace-box");
      const delBtn = card.querySelector(".sample-delete-btn");
      let repPreviewUrl = "";

      upBtn.onclick = () => reorderSamples(idx, idx - 1);
      downBtn.onclick = () => reorderSamples(idx, idx + 1);

      repBtn.onclick = () => repInput.click();
      repInput.onchange = () => {
        samplesErr.hidden = true;
        if (repPreviewUrl) URL.revokeObjectURL(repPreviewUrl);
        repPreviewUrl = "";
        const file = repInput.files?.[0];
        if (!file) {
          repBox.hidden = true;
          repBox.innerHTML = "";
          return;
        }
        const err = validateClientImage(file);
        if (err) {
          repInput.value = "";
          repBox.hidden = true;
          samplesErr.textContent = err;
          samplesErr.hidden = false;
          return;
        }
        repPreviewUrl = URL.createObjectURL(file);
        repBox.innerHTML = `
          <small><b>Replacement preview:</b></small>
          <img src="${repPreviewUrl}" alt="Replace preview">
          <small>${escapeHtml(file.name)} (${formatBytes(file.size)})</small>
          <div class="sample-card-btns">
            <button type="button" class="btn gold rep-confirm">Save Replace</button>
            <button type="button" class="btn ghost rep-cancel">Cancel</button>
          </div>
        `;
        repBox.hidden = false;

        repBox.querySelector(".rep-cancel").onclick = () => {
          if (repPreviewUrl) URL.revokeObjectURL(repPreviewUrl);
          repPreviewUrl = "";
          repInput.value = "";
          repBox.hidden = true;
          repBox.innerHTML = "";
        };

        repBox.querySelector(".rep-confirm").onclick = async () => {
          const fd = new FormData();
          fd.append("sample", file);
          try {
            await uploadWithProgress(
              "PUT",
              `/api/admin/books/${encodeURIComponent(bookId)}/samples/${idx}`,
              fd,
              samplesProgress,
              samplesErr
            );
            if (repPreviewUrl) URL.revokeObjectURL(repPreviewUrl);
            await loadDashboard();
          } catch {}
        };
      };

      delBtn.onclick = async () => {
        if (!confirm(`Delete sample page #${idx + 1} from this book?`)) return;
        samplesErr.hidden = true;
        delBtn.disabled = true;
        try {
          const res = await fetch(`/api/admin/books/${encodeURIComponent(bookId)}/samples/${idx}`, {
            method: "DELETE"
          });
          const d = await res.json();
          if (!res.ok) throw new Error(d.error || "Could not delete sample page");
          await loadDashboard();
        } catch (err) {
          samplesErr.textContent = err.message;
          samplesErr.hidden = false;
          delBtn.disabled = false;
        }
      };
    });
  });
}

function renderInquiries() {
  if (!(state.inquiries || []).length) {
    $("#inquiries-list").innerHTML = `<div class="inq-card">No customer enquiries yet.</div>`;
    return;
  }
  $("#inquiries-list").innerHTML = state.inquiries.map(inq => `
    <div class="inq-card">
      <div>
        <div><b>${escapeHtml(inq.name)}</b> · <a class="text-link" href="mailto:${escapeHtml(inq.email)}">${escapeHtml(inq.email)}</a>${inq.phone ? ` · ${escapeHtml(inq.phone)}` : ""}</div>
        <small>${escapeHtml(inq.created_at)} · <span class="badge ${inq.status === "REPLIED" ? "PAID" : ""}">${inq.status}</span></small>
        <p>${escapeHtml(inq.message)}</p>
      </div>
      <div>
        ${inq.status === "NEW"
          ? `<button type="button" class="btn gold mark-replied" data-inq="${inq.id}">Mark Replied</button>`
          : `<span class="badge PAID">Replied</span>`}
      </div>
    </div>
  `).join("");

  document.querySelectorAll(".mark-replied").forEach(btn => {
    btn.onclick = async () => {
      await fetch(`/api/admin/inquiries/${btn.dataset.inq}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "REPLIED" })
      });
      await loadDashboard();
    };
  });
}

$("#login-form").onsubmit = async e => {
  e.preventDefault();
  $("#login-err").hidden = true;
  const f = new FormData(e.target);
  const res = await fetch("/api/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: f.get("username"), password: f.get("password") })
  });
  const data = await res.json();
  if (!res.ok) {
    $("#login-err").textContent = data.error || "Login failed";
    $("#login-err").hidden = false;
    return;
  }
  showDashboard();
  await loadDashboard();
};

$("#logout-btn").onclick = async () => {
  await fetch("/api/admin/logout", { method: "POST" });
  showLogin();
};

$("#refresh-btn").onclick = loadDashboard;
$("#order-search").oninput = renderOrders;
$("#order-filter").onchange = renderOrders;

document.querySelectorAll(".tab").forEach(tab => {
  tab.onclick = () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.tab;
    ["orders", "books", "inquiries"].forEach(name => {
      $(`#tab-${name}`).hidden = name !== target;
    });
  };
});

$("#new-book-form").onsubmit = async e => {
  e.preventDefault();
  $("#new-book-err").hidden = true;
  const f = new FormData(e.target);
  const res = await fetch("/api/admin/books", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: f.get("id"),
      tag: f.get("tag"),
      title_ta: f.get("title_ta"),
      title_en: f.get("title_en"),
      price: Number(f.get("price")),
      stock: Number(f.get("stock")),
      isbn: f.get("isbn"),
      cover_url: f.get("cover_url"),
      description_en: f.get("description_en")
    })
  });
  const data = await res.json();
  if (!res.ok) {
    $("#new-book-err").textContent = data.error || "Could not add book";
    $("#new-book-err").hidden = false;
    return;
  }
  e.target.reset();
  await loadDashboard();
};

checkSession();
