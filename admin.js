const $ = s => document.querySelector(s);

let state = {
  orders: [],
  books: [],
  inquiries: [],
  stats: {}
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

function renderBooks() {
  $("#books-list").innerHTML = (state.books || []).map(b => `
    <div class="book-row" data-book-id="${escapeHtml(b.id)}">
      <img src="${escapeHtml(b.cover_url)}" alt="${escapeHtml(b.title_en)}">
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
  `).join("");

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
        const res = await fetch(`/api/admin/books/${encodeURIComponent(id)}`, {
          method: "DELETE"
        });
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
