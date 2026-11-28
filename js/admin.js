(function () {
  const C = window.SHOP_CONFIG;
  const { sizeEntries, isSplit, splitEntries, money, esc, imgTag, totalStock } = window.KERB;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  let products = [], orders = [], customers = [], campaigns = [], offers = [], messages = [], reviews = [], expenses = [], vouchers = [];
  const msgsForOrder = id => messages.filter(m => m.order_id === id);

  let tt;
  function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("show"), 2800); }
  const fmtDate = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const open = s => ($(s).hidden = false);
  const close = s => ($(s).hidden = true);
  $$(".overlay").forEach(o => o.addEventListener("click", e => { if (e.target === o || e.target.closest("[data-close]")) close("#" + o.id); }));

  function csv(rows, filename) {
    const keys = Object.keys(rows[0] || {});
    const body = [keys.join(","), ...rows.map(r => keys.map(k => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "text/csv" })); a.download = filename; a.click();
  }

  // ---------- auth ----------
  async function boot() {
    const session = await Store.session();
    if (!session) { $("#login").hidden = false; $("#app").hidden = true; return; }
    $("#login").hidden = true; $("#app").hidden = false;
    $("#demoBanner").hidden = Store.live;
    $("#demoTools").hidden = Store.live;
    $("#modeInfo").innerHTML = Store.live
      ? `<span class="pill paid">Live</span> Connected to Supabase as <strong>${esc(session.user.email)}</strong>. Payments via Stripe Checkout; emails via Brevo.`
      : `<span class="pill">Demo</span> Running on browser storage. Checkout is simulated and emails are not sent. See README.md to go live.`;
    await loadAll();
  }
  $("#loginForm").onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await Store.signIn(f.get("email"), f.get("password")); boot(); }
    catch (err) { $("#loginMsg").textContent = err.message; }
  };
  $("#signOut").onclick = async () => { await Store.signOut(); location.reload(); };

  // Keep the admin up to date without a page refresh: reload when you switch tabs or come back
  // to the page (at most every 15 seconds), so new orders and sign-ups appear.
  let lastLoad = 0;
  function refreshSoon() { if (Date.now() - lastLoad > 15000 && !$$(".overlay").some(o => !o.hidden)) loadAll(); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshSoon(); });
  window.addEventListener("focus", refreshSoon);
  async function loadAll() {
    lastLoad = Date.now();
    try {
      [products, orders, customers, campaigns] = await Promise.all([
        Store.getProducts({ includeInactive: true }), Store.getOrders(), Store.getCustomers(), Store.getCampaigns()
      ]);
    } catch (err) { toast("Load failed: " + err.message); return; }
    try { messages = await Store.getAllMessages(); } catch (err) { messages = []; console.warn("Messages unavailable:", err.message); }
    try { reviews = await Store.getReviews({ admin: true }); } catch (err) { reviews = []; console.warn("Reviews unavailable:", err.message); }
    try { expenses = await Store.getExpenses(); } catch (err) { expenses = []; console.warn("Expenses unavailable:", err.message); }
    try { vouchers = await Store.getVouchers(); } catch (err) { vouchers = []; console.warn("Vouchers unavailable:", err.message); }
    renderReviews(); renderExpenses(); renderVouchers();
    renderDashboard(); renderStock(); renderOrders(); renderCustomers(); renderEmail();
    loadOffers();
  }
  async function loadOffers() {
    try { offers = await Store.getOffers(); } catch (err) { offers = []; console.warn("Offers unavailable:", err.message); }
    renderOffers();
  }

  // ---------- tabs ----------
  // Tabs work with the phone's back gesture: any tab → back → Dashboard (never straight out to the shop)
  const TABS = ["dashboard", "stock", "orders", "customers", "offers", "vouchers", "reviews", "expenses", "email", "activity", "settings"];
  let curTab = "dashboard";
  function showTab(tab) {
    curTab = tab;
    $$("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    $$("[data-panel]").forEach(p => (p.hidden = p.dataset.panel !== tab));
    window.scrollTo(0, 0);
    if (tab === "settings") loadTermsEditor();
    if (["dashboard", "orders", "customers", "stock", "email", "reviews", "expenses", "vouchers"].includes(tab)) refreshSoon();
    if (tab === "activity") loadActivity(true);
  }
  function goTab(tab) {
    if (tab === curTab) return;
    if (tab === "dashboard") { if (history.state && history.state.tab && history.state.tab !== "dashboard") history.back(); else showTab(tab); return; }
    const url = location.pathname + location.search + "#" + tab;
    if (curTab === "dashboard") history.pushState({ tab }, "", url); else history.replaceState({ tab }, "", url);
    showTab(tab);
  }
  window.addEventListener("popstate", e => {
    const tab = (e.state && e.state.tab) || location.hash.slice(1) || "dashboard";
    $$(".overlay").forEach(o => (o.hidden = true));
    showTab(TABS.includes(tab) ? tab : "dashboard");
  });
  {
    const start = location.hash.slice(1);
    history.replaceState({ tab: "dashboard" }, "", location.pathname + location.search);
    if (TABS.includes(start) && start !== "dashboard") { history.pushState({ tab: start }, "", location.pathname + location.search + "#" + start); showTab(start); }
  }
  $("#tabs").addEventListener("click", e => { const tab = e.target.dataset.tab; if (tab) goTab(tab); });

  // ---------- dashboard ----------
  function renderDashboard() {
    const paid = orders.filter(o => o.status !== "refunded");
    // Money kept: refunded orders count as £0, part refunds are taken off
    const net = o => o.status === "refunded" ? 0 : Math.max(0, Number(o.total) - Number(o.refunded_amount || 0));
    const revenue = paid.reduce((a, o) => a + net(o), 0);
    const month = new Date().toISOString().slice(0, 7);
    const monthRev = paid.filter(o => o.created_at.startsWith(month)).reduce((a, o) => a + net(o), 0);
    const units = products.reduce((a, p) => a + totalStock(p), 0);
    const subs = customers.filter(c => c.marketing_opt_in).length;
    const toShip = orders.filter(o => o.status === "paid" || o.status === "packed").length;
    // Profit = money taken (after refunds) minus everything logged in Expenses
    const spent = expenses.reduce((a, e) => a + Number(e.price || 0), 0);
    const monthSpent = expenses.filter(e => (e.bought_on || "").startsWith(month)).reduce((a, e) => a + Number(e.price || 0), 0);
    const profit = revenue - spent, monthProfit = monthRev - monthSpent;
    const signed = n => (n < 0 ? "−" : "") + money(Math.abs(n));
    $("#kpis").innerHTML = [
      ["Revenue (all time)", money(revenue), "", "orders"],
      ["Spent (all time)", money(spent), "", "expenses"],
      ["Profit (all time)", signed(profit), profit < 0 ? "neg" : "pos", "expenses"],
      ["Profit this month", signed(monthProfit), monthProfit < 0 ? "neg" : "pos", "expenses", `${money(monthRev)} in · ${money(monthSpent)} out`],
      ["Orders to ship", toShip, "", "toship"], ["Units in stock", units, "", "stock"],
      ["Customers", customers.length, "", "customers"], ["Subscribers", subs, "", "subs"]
    ].map(([l, v, cls, go, sub]) => `<button type="button" class="kpi kpi-link" data-kpi="${go}"><div class="label">${l}</div><div class="val ${cls}">${v}</div>${sub ? `<div class="small">${sub}</div>` : ""}</button>`).join("");

    // What he actually has on the shelf (sizes with 1+ in stock), grouped by product
    const have = [];
    products.forEach(p => sizeEntries(p).forEach(([s, n]) => { if (n > 0) have.push({ p, s, n }); }));
    $("#lowStock").innerHTML = have.length ? have.map(({ p, s, n }) =>
      `<button type="button" class="mini mini-link" data-goprod="${esc(p.id)}"><span>${esc(p.name)} — ${esc(s)}${p.active ? "" : ' <span class="small">(hidden)</span>'}</span><span><span class="pill ${n <= C.lowStockThreshold ? "packed" : "on"}">${n} in stock</span> ›</span></button>`).join("")
      : `<p class="small">Nothing in stock right now — everything is ordered in.</p>`;
    $("#recentOrders").innerHTML = orders.length ? orders.slice(0, 6).map(o =>
      `<button type="button" class="mini mini-link" data-goto="${esc(o.id)}"><span>${esc(o.id)} · ${esc(o.customer_email)}</span><span>${money(o.total)} <span class="pill ${o.status}">${o.status}</span> ›</span></button>`).join("")
      : `<p class="small">No orders yet.</p>`;
  }

  // ---------- stock ----------
  function renderStock() {
    const term = $("#stockSearch").value.toLowerCase();
    const list = products.filter(p => (p.name + p.category).toLowerCase().includes(term));
    $("#stockTable").innerHTML = `<thead><tr><th></th><th>Product</th><th>Price</th><th>Stock by size (edit inline)</th><th>Total</th><th>Status / when out of stock</th></tr></thead><tbody>` +
      list.map(p => `<tr class="pc">
        <td class="pc-img">${imgTag(p.image, p.name, "thumb")}</td>
        <td class="pc-name"><a href="#" data-edit="${esc(p.id)}"><strong>${esc(p.name)}</strong></a><div class="small">${esc(p.category)}</div>${p.active ? `<button type="button" class="link small copy-link" data-link="${esc(p.id)}">🔗 Copy link</button>` : ""}</td>
        <td class="pc-price">${money(p.price)}</td>
        <td class="pc-sizes"><div class="stock-cells">${sizeEntries(p).map(([s, n]) =>
          `<label class="sc ${n == 0 ? "zero" : n <= C.lowStockThreshold ? "low" : ""}"><small>${esc(s)}</small><input type="number" min="0" value="${n}" data-pid="${esc(p.id)}" data-size="${esc(s)}"></label>`).join("")}</div></td>
        <td class="pc-total"><strong>${totalStock(p)}</strong><span class="pc-label"> in stock</span></td>
        <td class="pc-status">${p.active ? '<span class="pill on">Live</span>' : '<span class="pill">Hidden</span>'}
          <div class="small" style="margin-top:.3rem">${p.allow_backorder !== false ? "Wait time: " + esc(p.lead_time || "5–8 business days") : "No orders when out of stock"}</div>
          <div class="small">Delivery: ${money(p.shipping_cost ?? C.shippingCost)}</div></td></tr>`).join("") + "</tbody>";
  }
  $("#stockSearch").oninput = renderStock;
  $("#stockTable").addEventListener("change", async e => {
    const i = e.target; if (!i.dataset.pid) return;
    const p = products.find(x => x.id === i.dataset.pid);
    p.sizes = { ...p.sizes, [i.dataset.size]: Math.max(0, parseInt(i.value || 0, 10)) };
    try { await Store.saveProduct(p); toast(`Stock updated: ${p.name} ${i.dataset.size} → ${p.sizes[i.dataset.size]}`); renderStock(); renderDashboard(); }
    catch (err) { toast(err.message); }
  });
  $("#stockTable").addEventListener("click", e => { const a = e.target.closest("[data-edit]"); if (a) { e.preventDefault(); editProduct(a.dataset.edit); } });
  // Shareable product link (for TikTok bio, Snapchat, WhatsApp…)
  $("#stockTable").addEventListener("click", async e => {
    const b = e.target.closest("[data-link]"); if (!b) return;
    const url = location.origin + location.pathname.replace(/[^/]*$/, "") + "p/" + encodeURIComponent(b.dataset.link) + "/";
    try { await navigator.clipboard.writeText(url); toast("Link copied: " + url); } catch { prompt("Copy this link:", url); }
  });
  $("#addProduct").onclick = () => editProduct(null);

  const PRESETS = {
    shoe: ["UK 6", "UK 7", "UK 8", "UK 9", "UK 10", "UK 11"],
    clothing: ["XS", "S", "M", "L", "XL", "XXL"],
    one: ["One size"]
  };
  function sizeRow(s = "", n = 0) {
    return `<div class="size-row"><input placeholder="Size" value="${esc(s)}"><input type="number" min="0" value="${n}"><button type="button" data-rmsize>×</button></div>`;
  }
  function editProduct(id) {
    const p = products.find(x => x.id === id) || { name: "", category: "trainers", price: "", badge: "", image: "", description: "", active: true, sizes: Object.fromEntries(PRESETS.shoe.map(s => [s, 0])) };
    const f = $("#productForm");
    f.dataset.id = p.id || "";
    $("#peTitle").textContent = p.id ? "Edit product" : "New product";
    ["name", "category", "price", "badge", "image", "description"].forEach(k => (f.elements[k].value = p[k] ?? ""));
    f.elements.active.checked = !!p.active;
    f.elements.allow_backorder.checked = p.allow_backorder !== false;
    f.elements.lead_time.value = p.lead_time || "5–8 business days";
    if (isSplit(p)) {
      const { top, bottom } = splitEntries(p);
      $("#sizeRows").innerHTML = top.map(([s, n]) => sizeRow(s, n)).join("");
      $("#sizeRowsB").innerHTML = bottom.map(([s, n]) => sizeRow(s, n)).join("");
    } else {
      $("#sizeRows").innerHTML = sizeEntries(p).map(([s, n]) => sizeRow(s, n)).join("");
      $("#sizeRowsB").innerHTML = "";
    }
    setSplit(isSplit(p));
    $("#deleteProduct").hidden = !p.id;
    f.elements.family_price.value = p.family_price ?? "";
    f.elements.shipping_cost.value = p.shipping_cost ?? C.shippingCost;
    $("#offerBox").hidden = !p.id; // offers need a saved product
    $("#ofEmail").value = ""; $("#ofName").value = ""; $("#ofMsg").textContent = "";
    $("#ofPrice").value = p.family_price ?? "";
    $("#ofQty").value = "1"; $("#ofDays").value = "14";
    previewImg();
    open("#productEditor");
  }
  function previewImg() { const v = $("#productForm").elements.image.value; $("#imgPreview").innerHTML = imgTag(v, $("#productForm").elements.name.value || "Preview"); }
  $("#productForm").elements.image.oninput = previewImg;
  $("#photoInput").onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    const msg = $("#uploadMsg"); const btn = $(".upload-btn");
    msg.textContent = "Uploading…"; btn.style.opacity = .5;
    try {
      const url = await Store.uploadImage(file);
      $("#productForm").elements.image.value = url;
      previewImg();
      msg.textContent = "Photo added ✓ — remember to Save product.";
    } catch (err) { msg.textContent = "Upload failed: " + err.message; }
    btn.style.opacity = 1; e.target.value = "";
  };
  $("#addSize").onclick = () => $("#sizeRows").insertAdjacentHTML("beforeend", sizeRow());
  $("#addSizeB").onclick = () => $("#sizeRowsB").insertAdjacentHTML("beforeend", sizeRow());
  ["#sizeRows", "#sizeRowsB"].forEach(id => $(id).addEventListener("click", e => { if (e.target.dataset.rmsize !== undefined) e.target.parentElement.remove(); }));
  $$("[data-preset]").forEach(b => b.onclick = () => {
    const rows = PRESETS[b.dataset.preset].map(s => sizeRow(s, 0)).join("");
    $("#sizeRows").innerHTML = rows;
    if ($("#splitSizes").checked) $("#sizeRowsB").innerHTML = rows;
  });
  // Tracksuits: separate Top and Bottoms size lists (saved as "Top M", "Bottoms L"…)
  function setSplit(on) {
    $("#splitSizes").checked = on;
    $("#topHead").hidden = !on; $("#bottomBox").hidden = !on;
    $("#addSize").textContent = on ? "+ Add top size" : "+ Add size";
  }
  $("#splitSizes").onchange = e => {
    // Ticking it starts the bottoms with the same sizes and stock as the top (each full set he has = one top + one bottoms)
    if (e.target.checked && !$("#sizeRowsB").children.length)
      $("#sizeRowsB").innerHTML = $$("#sizeRows .size-row").map(r => { const [s, n] = r.querySelectorAll("input"); return sizeRow(s.value, n.value); }).join("");
    setSplit(e.target.checked);
  };
  $("#productForm").onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const sizes = {};
    const split = $("#splitSizes").checked;
    const readRows = (sel, prefix) => $$(sel + " .size-row").forEach(r => { const [s, n] = r.querySelectorAll("input"); if (s.value.trim()) sizes[prefix + s.value.trim()] = Math.max(0, parseInt(n.value || 0, 10)); });
    readRows("#sizeRows", split ? "Top " : "");
    if (split) {
      readRows("#sizeRowsB", "Bottoms ");
      if (!Object.keys(sizes).some(k => k.startsWith("Top ")) || !Object.keys(sizes).some(k => k.startsWith("Bottoms ")))
        return toast("Add at least one top size and one bottoms size (or untick 'sized separately').");
    }
    const p = { ...(products.find(x => x.id === f.dataset.id) || {}), id: f.dataset.id || undefined,
      name: f.elements.name.value.trim(), category: f.elements.category.value, price: Number(f.elements.price.value),
      badge: f.elements.badge.value.trim(), image: f.elements.image.value.trim(), description: f.elements.description.value.trim(),
      active: f.elements.active.checked, sizes,
      allow_backorder: f.elements.allow_backorder.checked, lead_time: f.elements.lead_time.value.trim() || "5–8 business days",
      family_price: f.elements.family_price.value === "" ? null : Number(f.elements.family_price.value),
      shipping_cost: f.elements.shipping_cost.value === "" ? C.shippingCost : Math.max(0, Number(f.elements.shipping_cost.value)) };
    if (!p.id) delete p.id;
    try { await Store.saveProduct(p); close("#productEditor"); toast("Product saved"); loadAll(); }
    catch (err) { toast(err.message); }
  };
  $("#deleteProduct").onclick = async () => {
    const id = $("#productForm").dataset.id;
    if (!id || !confirm("Delete this product permanently? (Tip: untick 'Visible' to hide it instead.)")) return;
    await Store.deleteProduct(id); close("#productEditor"); toast("Product deleted"); loadAll();
  };

  // ---------- friends & family offers ----------
  $("#ofSend").onclick = async () => {
    const id = $("#productForm").dataset.id;
    const email = $("#ofEmail").value.trim(), price = $("#ofPrice").value;
    const msg = $("#ofMsg");
    if (!email) return (msg.textContent = "Enter their email address.");
    if (price === "") return (msg.textContent = "Enter their price.");
    const btn = $("#ofSend"); btn.disabled = true; msg.textContent = "Sending…";
    try {
      const res = await Store.sendOffer({ product_id: id, email, name: $("#ofName").value.trim(), price: Number(price),
        max_qty: Number($("#ofQty").value), expires_days: Number($("#ofDays").value) });
      msg.innerHTML = (res.emailed ? `✓ Sent to ${esc(email)}. ` : `⚠ ${esc(res.error || "Email failed")} — you can send them the link yourself: `)
        + `<a href="${esc(res.url)}" target="_blank" rel="noopener">their link</a> <button type="button" class="copy-link" data-copy="${esc(res.url)}">copy link</button>`;
      $("#ofEmail").value = ""; $("#ofName").value = "";
      loadOffers();
    } catch (err) { msg.textContent = "Couldn't send: " + err.message; }
    btn.disabled = false;
  };
  document.addEventListener("click", e => {
    const c = e.target.closest("[data-copy]"); if (!c) return;
    try { navigator.clipboard.writeText(c.dataset.copy); toast("Link copied"); } catch { toast(c.dataset.copy); }
  });
  function offerStatus(o) {
    if (o.status === "used") return ["used", "Used"];
    if (o.status === "cancelled") return ["closed", "Cancelled"];
    if (o.expires_at && new Date(o.expires_at) < new Date()) return ["closed", "Expired"];
    if (o.status === "reserved") return ["open", "At checkout"];
    return ["open", "Not used yet"];
  }
  function renderOffers() {
    const f = $("#offerFilter").value;
    const shop = location.origin + location.pathname.replace(/admin\.html$/, "");
    const term = $("#offerSearch").value.trim().toLowerCase();
    const text = o => [o.name, o.email, o.products?.name, o.product_id, o.note, o.order_id].join(" ").toLowerCase();
    const list = offers.filter(o => (!f || offerStatus(o)[0] === f) && (!term || term.split(/\s+/).every(w => text(o).includes(w))));
    $("#offersTable").innerHTML = `<thead><tr><th>Sent</th><th>To</th><th>Item</th><th>Price</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>` +
      (list.length ? list.map(o => {
        const [kind, label] = offerStatus(o);
        const pill = kind === "used" ? "paid" : kind === "closed" ? "refunded" : "packed";
        const link = `${shop}?offer=${encodeURIComponent(o.token)}`;
        return `<tr>
          <td>${fmtDate(o.created_at)}</td>
          <td>${esc(o.name || "")}<div class="small">${esc(o.email)}</div></td>
          <td>${esc(o.products?.name || o.product_id)}${o.max_qty > 1 ? `<div class="small">up to ${o.max_qty} items</div>` : ""}</td>
          <td>${money(o.price)}</td>
          <td>${o.expires_at ? fmtDate(o.expires_at) : "Never"}</td>
          <td><span class="pill ${pill}">${label}</span>${o.order_id ? `<div class="small">${esc(o.order_id)}</div>` : ""}</td>
          <td>${kind === "open" ? `<button class="copy-link" data-copy="${esc(link)}">copy link</button> <button class="copy-link" data-cancel="${esc(o.token)}">cancel</button>` : ""}</td></tr>`;
      }).join("") : `<tr><td colspan="7" class="small">${term || f ? "No offers match your search." : Store.live ? "No offers yet. Open a product in Stock to send one." : "Offers work once the shop is live (connected to Supabase)."}</td></tr>`) + "</tbody>";
  }
  $("#offerFilter").onchange = renderOffers;
  $("#offerSearch").oninput = renderOffers;
  $("#offersTable").addEventListener("click", async e => {
    const t = e.target.dataset.cancel; if (!t) return;
    if (!confirm("Cancel this offer? The link will stop working.")) return;
    try { await Store.cancelOffer(t); toast("Offer cancelled"); loadOffers(); } catch (err) { toast(err.message); }
  });

  // ---------- orders ----------
  const STATUSES = ["paid", "packed", "shipped", "delivered", "refunded"];
  function trackCell(o) {
    if (!o.tracking_number) return o.status === "shipped" || o.status === "delivered" ? `<button class="small link" data-ship="${esc(o.id)}">+ Add tracking</button>` : "";
    const url = window.EMAIL_T ? window.EMAIL_T.trackingUrl(o.carrier, o.tracking_number) : "";
    const num = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(o.tracking_number)}</a>` : esc(o.tracking_number);
    return `<div class="small">${esc(o.carrier || "")}</div>${num} <button class="small link" data-ship="${esc(o.id)}">edit</button>`;
  }
  // "Message customer": write and send an email from inside admin; past messages show on the order
  let msgOrder = null;
  async function openMessage(id) {
    const o = orders.find(x => x.id === id); if (!o) return;
    msgOrder = o;
    const f = $("#msgForm"); f.reset();
    f.elements.subject.value = `Your HS Sourced It order ${o.id}`;
    const first = (o.customer_name || "").trim().split(/\s+/)[0];
    f.elements.message.value = `Hi${first ? " " + first : ""},\n\n\n\nThanks,\nHS Sourced It`;
    $("#msgTo").textContent = `To ${o.customer_name ? o.customer_name + " · " : ""}${o.customer_email} · order ${o.id}`;
    $("#msgHistory").innerHTML = "";
    open("#msgEditor");
    const ta = f.elements.message; const pos = ta.value.indexOf("\n\n") + 2; ta.focus(); ta.setSelectionRange(pos, pos);
    try {
      const msgs = msgsForOrder(o.id).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
      $("#msgHistory").innerHTML = msgs.length ? `<h3>Previous messages</h3>` + msgs.map(m => `<div class="msg ${m.direction === "in" ? "in" : "out"}">
        <div class="small">${m.direction === "in" ? "From customer" : "Sent"} · ${fmtDate(m.created_at)} · ${esc(m.subject)}</div><div class="msg-body">${esc(m.body)}</div></div>`).join("") : "";
    } catch (err) { /* history is a nice-to-have; sending still works */ }
  }
  $("#ordersTable").addEventListener("click", e => { const b = e.target.closest("[data-msg]"); if (b) openMessage(b.dataset.msg); });
  $("#msgForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target; const btn = $("#msgSend");
    btn.disabled = true; btn.textContent = "Sending…";
    try {
      const res = await Store.sendMessage(msgOrder.id, f.elements.subject.value.trim(), f.elements.message.value.trim());
      toast(res.demo ? "Saved (demo — email not sent)" : `Message sent to ${msgOrder.customer_email} ✓`);
      if (res.message) messages.unshift(res.message); else { try { messages = await Store.getAllMessages(); } catch (_) {} }
      close("#msgEditor"); renderOrders();
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; btn.textContent = "Send message"; }
  };
  // Review line on each order: reviewed / asked / button to ask
  function reviewCell(o) {
    if (!o.customer_email || o.status === "refunded") return "";
    const got = reviews.filter(r => r.order_id === o.id);
    if (got.length) return `<button type="button" class="msg-count" data-gorev="${esc(o.id)}">⭐ Reviewed (${got.map(r => r.rating + "★").join(", ")})</button>`;
    if (o.review_requested_at) return `<div class="small rev-line">⭐ Review asked ${fmtDate(o.review_requested_at)} · <button type="button" class="link small" data-askrev="${esc(o.id)}">send again</button></div>`;
    if (o.status === "shipped" || o.status === "delivered") return `<button type="button" class="msg-count" data-askrev="${esc(o.id)}">⭐ Ask for a review</button>`;
    return "";
  }
  $("#ordersTable").addEventListener("click", async e => {
    const g = e.target.closest("[data-gorev]");
    if (g) { goTab("reviews"); $("#revSearch").value = g.dataset.gorev; $("#revFilter").value = ""; return renderReviews(); }
    const b = e.target.closest("[data-askrev]"); if (!b) return;
    const o = orders.find(x => x.id === b.dataset.askrev);
    if (!confirm(`Email ${o.customer_email} a link to review their order?`)) return;
    b.disabled = true;
    try {
      const res = await Store.requestReview(o.id);
      Object.assign(o, res.order || { review_requested_at: new Date().toISOString() });
      toast(res.demo ? "Review link made (demo — email not sent)" : `Review request sent to ${o.customer_email} ✓`);
      renderOrders();
    } catch (err) { toast(err.message); b.disabled = false; }
  });
  function renderOrders() {
    const st = $("#orderFilter").value;
    const term = $("#orderSearch").value.trim().toLowerCase();
    const text = o => [o.id, o.customer_name, o.customer_email, o.shipping_address, o.tracking_number, o.status,
      ...(o.items || []).map(i => `${i.name} ${i.size}`)].join(" ").toLowerCase();
    const list = orders.filter(o => (!st || (st === "toship" ? (o.status === "paid" || o.status === "packed") : o.status === st)) && (!term || term.split(/\s+/).every(w => text(o).includes(w))));
    $("#ordersTable").innerHTML = `<thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>Tracking</th></tr></thead><tbody>` +
      (list.length ? list.map(o => `<tr data-row="${esc(o.id)}" class="oc">
        <td class="oc-head"><strong>${esc(o.id)}</strong><span class="oc-date">${fmtDate(o.created_at)}</span><span class="oc-total">${money(o.total)}${Number(o.refunded_amount) > 0 && o.status !== "refunded" ? ` <span class="small">(£${Number(o.refunded_amount).toFixed(2)} refunded)</span>` : ""}</span>${o.offer_token ? `<div><span class="pill on">Friends & family</span></div>` : ""}</td><td class="oc-hide">${fmtDate(o.created_at)}</td>
        <td class="oc-cust">${esc(o.customer_name || "")}<div class="small">${esc(o.customer_email)}</div>${o.shipping_address ? `<div class="small">${esc(o.shipping_address)}</div>` : ""}${o.customer_email ? `<button type="button" class="email-cust" data-msg="${esc(o.id)}">✉ Message customer</button>` : ""}${msgsForOrder(o.id).length ? `<button type="button" class="msg-count" data-msg="${esc(o.id)}">💬 ${msgsForOrder(o.id).length} message${msgsForOrder(o.id).length === 1 ? "" : "s"} · view</button>` : ""}</td>
        <td class="oc-items">${(o.items || []).map(i => `<div class="oc-item">${i.qty}× ${esc(i.name)} <span class="small">(${esc(i.size)})</span>${i.backorder ? ` <span class="pill wait">${esc(i.lead_time || "Out of stock")}</span>` : ""}</div>`).join("")}</td>
        <td class="oc-hide">${money(o.total)}</td>
        <td class="oc-status"><select data-oid="${esc(o.id)}">${STATUSES.map(s => `<option ${s === o.status ? "selected" : ""}>${s}</option>`).join("")}</select><button type="button" class="msg-count" data-hist="${esc(o.id)}">🕘 History</button>${reviewCell(o)}</td>
        <td class="oc-track">${trackCell(o)}</td></tr>`).join("")
      : `<tr><td colspan="7" class="small">${$("#orderSearch").value.trim() || $("#orderFilter").value ? "No orders match your search." : "No orders."}</td></tr>`) + "</tbody>";
  }
  $("#orderFilter").onchange = renderOrders;
  $("#orderSearch").oninput = renderOrders;
  $("#ordersTable").addEventListener("change", async e => {
    const id = e.target.dataset.oid; if (!id) return;
    const o = orders.find(x => x.id === id);
    if (e.target.value === "shipped") { e.target.value = o.status; return openShip(o); }
    const status = e.target.value;
    // Marking delivered emails the customer a review link (first time only)
    const willAsk = status === "delivered" && o.customer_email && !o.review_requested_at;
    try {
      const res = await Store.updateOrder(id, { status, carrier: o.carrier || "", tracking_number: o.tracking_number || "" });
      if (res && res.order) Object.assign(o, res.order); o.status = status;
      toast(res && res.reviewError ? res.reviewError
        : res && res.reviewRequested ? `${id} delivered — ${res.demo ? "review link made (demo: no email)" : "review request emailed ✓"}`
        : willAsk && res && !res.demo ? `${id} marked delivered` : `${id} marked ${status}`);
      renderOrders(); renderDashboard();
    }
    catch (err) { toast(err.message); }
  });
  $("#ordersTable").addEventListener("click", e => { const b = e.target.closest("[data-ship]"); if (b) openShip(orders.find(o => o.id === b.dataset.ship)); });

  // "Mark as shipped" dialog
  function openShip(o) {
    const f = $("#shipForm"); f.dataset.id = o.id;
    $("#shipTitle").textContent = `Ship ${o.id}`;
    $("#shipWho").textContent = `${o.customer_name || ""} ${o.customer_email}`.trim();
    const names = window.EMAIL_T ? window.EMAIL_T.CARRIER_NAMES : ["Royal Mail", "Evri", "DPD", "DHL", "UPS", "Parcelforce", "Yodel", "Other"];
    f.elements.carrier.innerHTML = names.map(n => `<option ${n === (o.carrier || "Royal Mail") ? "selected" : ""}>${n}</option>`).join("");
    f.elements.tracking_number.value = o.tracking_number || "";
    f.elements.notify.checked = o.status !== "shipped" && o.status !== "delivered";
    $("#shipNote").textContent = Store.live ? "" : "Demo mode — no email will actually be sent.";
    open("#shipEditor");
  }
  $("#previewShip").onclick = () => {
    const f = $("#shipForm"); const o = orders.find(x => x.id === f.dataset.id);
    showAutoPreview("shipped", { orderId: o.id, name: o.customer_name, items: o.items, carrier: f.elements.carrier.value, trackingNumber: f.elements.tracking_number.value });
    close("#shipEditor");
    goTab("email");
  };
  $("#shipForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target; const o = orders.find(x => x.id === f.dataset.id);
    const patch = { status: "shipped", carrier: f.elements.carrier.value, tracking_number: f.elements.tracking_number.value.trim() };
    const btn = f.querySelector("button.btn-accent"); btn.disabled = true;
    try {
      const res = await Store.updateOrder(o.id, patch, f.elements.notify.checked);
      Object.assign(o, patch);
      close("#shipEditor"); renderOrders(); renderDashboard();
      toast(res.emailed ? `${o.id} shipped — customer emailed ✓` : res.demo && f.elements.notify.checked ? `${o.id} shipped (demo: email not sent)` : `${o.id} marked shipped`);
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  };
  $("#exportOrders").onclick = () => csv(orders.map(o => ({ id: o.id, date: o.created_at, email: o.customer_email, name: o.customer_name, total: o.total, status: o.status,
    items: (o.items || []).map(i => `${i.qty}x ${i.name} (${i.size})`).join("; ") })), "orders.csv");

  // ---------- customers / CRM ----------
  function renderCustomers() {
    const term = $("#custSearch").value.toLowerCase();
    const cf = $("#custFilter").value;
    const list = customers.filter(c => [c.name, c.email, (c.tags || []).join(" ")].join(" ").toLowerCase().includes(term)
      && (!cf || (cf === "subs" ? c.marketing_opt_in : (c.order_count > 0 || orders.some(o => o.customer_email === c.email)))));
    $("#custTable").innerHTML = `<thead><tr><th>Customer</th><th>Tags</th><th>Orders</th><th>Spent</th><th>Marketing</th><th>Joined</th></tr></thead><tbody>` +
      (list.length ? list.map(c => `<tr class="click" data-email="${esc(c.email)}">
        <td><strong>${esc(c.name || "—")}</strong><div class="small">${esc(c.email)}</div></td>
        <td>${(c.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join("")}</td>
        <td>${c.order_count || 0}</td><td>${money(c.total_spent)}</td>
        <td>${c.marketing_opt_in ? '<span class="pill on">Subscribed</span>' : '<span class="pill">No</span>'}</td>
        <td>${fmtDate(c.created_at)}</td></tr>`).join("")
      : `<tr><td colspan="6" class="small">No customers yet.</td></tr>`) + "</tbody>";
  }
  $("#custSearch").oninput = renderCustomers;
  $("#custFilter").onchange = renderCustomers;
  // Dashboard numbers open the matching list
  $("#kpis").addEventListener("click", e => {
    const k = e.target.closest("[data-kpi]"); if (!k) return;
    const go = k.dataset.kpi;
    if (go === "orders" || go === "toship") { goTab("orders"); $("#orderSearch").value = ""; $("#orderFilter").value = go === "toship" ? "toship" : ""; renderOrders(); }
    else if (go === "stock" || go === "expenses") goTab(go);
    else { goTab("customers"); $("#custSearch").value = ""; $("#custFilter").value = go === "subs" ? "subs" : ""; renderCustomers(); }
  });
  $("#custTable").addEventListener("click", e => { const r = e.target.closest("[data-email]"); if (r) editCustomer(r.dataset.email); });
  $("#addCustomer").onclick = () => editCustomer(null);
  // Welcome code line on the customer record (+ a button to send one if it failed at sign-up)
  function renderCustCode(c) {
    const box = $("#custCode");
    if (c.welcome_code) {
      const exp = c.welcome_code_expires_at;
      box.innerHTML = `Welcome code: <strong>${esc(c.welcome_code)}</strong>${exp ? ` · ${new Date(exp) < new Date() ? "expired" : "use by"} ${fmtDate(exp)}` : ""} <span class="small">(Stripe shows whether it's been used)</span>`;
    } else if (c.welcome_code_failed_at) {
      box.innerHTML = `Welcome code: <strong>none</strong> — it didn't generate at sign-up. <button type="button" class="btn btn-ghost btn-sm" id="sendCode">Send welcome code</button>`;
      $("#sendCode").onclick = async () => {
        const b = $("#sendCode"); b.disabled = true; b.textContent = "Sending…";
        try {
          const r = await Store.sendWelcomeCode(c.email);
          Object.assign(c, { welcome_code: r.code, welcome_code_expires_at: r.expiresAt, welcome_code_failed_at: null });
          toast(r.demo ? "Demo — no email sent" : `Sent ${r.code} to ${c.email} ✓`);
          renderCustCode(c);
        } catch (err) { toast(err.message); b.disabled = false; b.textContent = "Send welcome code"; }
      };
    } else if (c.marketing_opt_in) {
      box.innerHTML = `Welcome code: <strong>none</strong> <span class="small">(joined before personal codes)</span>`;
    } else box.innerHTML = "";
  }
  function editCustomer(email) {
    const c = customers.find(x => x.email === email) || { name: "", email: "", phone: "", tags: [], notes: "", marketing_opt_in: false };
    const f = $("#custForm"); f.dataset.email = c.email;
    ["name", "email", "phone", "notes"].forEach(k => (f.elements[k].value = c[k] || ""));
    f.elements.tags.value = (c.tags || []).join(", ");
    f.elements.marketing_opt_in.checked = !!c.marketing_opt_in;
    const theirs = orders.filter(o => o.customer_email === c.email);
    $("#custOrders").innerHTML = theirs.length ? theirs.map(o => `<button type="button" class="mini mini-link" data-goto="${esc(o.id)}"><span>${esc(o.id)} · ${fmtDate(o.created_at)}</span><span>${money(o.total)} <span class="pill ${o.status}">${o.status}</span> ›</span></button>`).join("") : "No orders yet.";
    renderCustCode(c);
    $("#deleteCustomer").hidden = !c.email;
    open("#custEditor");
  }
  // Click an order in a customer's history → jump to it on the Orders tab
  function goToOrder(id) {
    close("#custEditor");
    goTab("orders");
    $("#orderFilter").value = ""; renderOrders();
    const row = $$("#ordersTable tr[data-row]").find(r => r.dataset.row === id);
    if (!row) return toast("Couldn't find that order");
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
  }
  $("#recentOrders").addEventListener("click", e => { const b = e.target.closest("[data-goto]"); if (b) goToOrder(b.dataset.goto); });
  $("#lowStock").addEventListener("click", e => { const b = e.target.closest("[data-goprod]"); if (b) { goTab("stock"); editProduct(b.dataset.goprod); } });
  $("#custOrders").addEventListener("click", e => { const b = e.target.closest("[data-goto]"); if (b) goToOrder(b.dataset.goto); });
  $("#custForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const existing = customers.find(x => x.email === f.dataset.email) || {};
    const c = { ...existing, name: f.elements.name.value.trim(), email: f.elements.email.value.trim().toLowerCase(), phone: f.elements.phone.value.trim(),
      tags: f.elements.tags.value.split(",").map(t => t.trim().toLowerCase()).filter(Boolean), notes: f.elements.notes.value, marketing_opt_in: f.elements.marketing_opt_in.checked };
    try { await Store.saveCustomer(c); close("#custEditor"); toast("Customer saved"); loadAll(); } catch (err) { toast(err.message); }
  };
  $("#deleteCustomer").onclick = async () => {
    const email = $("#custForm").dataset.email;
    if (!email || !confirm(`Delete ${email} and their CRM record?`)) return;
    await Store.deleteCustomer(email); close("#custEditor"); toast("Customer deleted"); loadAll();
  };
  $("#exportCustomers").onclick = () => csv(customers.map(c => ({ name: c.name, email: c.email, phone: c.phone, tags: (c.tags || []).join(" "), orders: c.order_count, spent: c.total_spent, marketing: c.marketing_opt_in, notes: c.notes })), "customers.csv");

  // ---------- email ----------
  const TEMPLATES = {
    drop: { subject: "🔥 New drop lands Friday", html: `<h1>New drop. Friday 7pm.</h1>\n<p>Fresh trainers and tracksuits are landing this Friday. Subscribers get first access.</p>\n<p><a href="SHOP_URL" class="btn">Shop the drop</a></p>` },
    restock: { subject: "It's back. Restock just landed.", html: `<h1>Back in stock.</h1>\n<p>The pieces you missed are back — but not for long. Sizes are limited.</p>\n<p><a href="SHOP_URL" class="btn">Grab yours</a></p>` },
    sale: { subject: "20% off this weekend only", html: `<h1>20% off. 48 hours.</h1>\n<p>Use code <strong>HS20</strong> at checkout. Ends Sunday midnight.</p>\n<p><a href="SHOP_URL" class="btn">Shop the sale</a></p>` }
  };
  const shopUrl = () => location.origin + location.pathname.replace(/admin\.html$/, "");
  const logoUrl = () => shopUrl() + "images/logo.png";
  const fakeUnsub = h => h.replace("{{unsubscribe}}", '<a href="#" style="color:#999">Unsubscribe</a>');
  function wrapEmail(inner) {
    if (!window.EMAIL_T) return inner;
    return window.EMAIL_T.campaignEmail({ inner, shopUrl: shopUrl(), logoUrl: logoUrl() });
  }
  // Previews of the automatic emails
  const SAMPLE_ITEMS = [{ name: "Travis Scott x Jordan 1 Low 'Olive'", size: "UK 9", qty: 1, price: 220 }];
  function showAutoPreview(kind, data = {}) {
    const T = window.EMAIL_T; if (!T) return toast("Email designs still loading — try again");
    const base = { shopUrl: shopUrl(), logoUrl: logoUrl() };
    const e = kind === "welcome" ? T.welcomeEmail({ ...base, name: "Jayden", code: "WELCOME-7KQ2MX", percent: C.welcomePercent, expiresAt: new Date(Date.now() + 30 * 86400000), ...data })
      : kind === "order" ? T.orderConfirmedEmail({ ...base, orderId: "ORD-7F3K2Q", name: "Jayden Reid", items: SAMPLE_ITEMS, total: 220, address: "12 High Street, Leeds, LS1 4AB", ...data })
      : T.orderShippedEmail({ ...base, orderId: "ORD-7F3K2Q", name: "Jayden Reid", items: SAMPLE_ITEMS, carrier: "Royal Mail", trackingNumber: "AB123456789GB", ...data });
    $("#preview").srcdoc = fakeUnsub(e.html);
    $("#previewSubject").textContent = "Subject: " + e.subject;
  }
  $("#autoEmails").addEventListener("click", e => { const k = e.target.dataset.auto; if (k) showAutoPreview(k); });
  function segments() {
    const tags = new Set(); customers.forEach(c => (c.tags || []).forEach(t => tags.add(t)));
    return ["all", ...tags];
  }
  function segCount() {
    const s = $("#segment").value;
    const n = customers.filter(c => c.marketing_opt_in && (s === "all" || (c.tags || []).includes(s))).length;
    $("#segCount").textContent = `${n} subscribed recipient${n === 1 ? "" : "s"}`;
  }
  function renderEmail() {
    const cur = $("#segment").value || "all";
    $("#segment").innerHTML = segments().map(s => `<option value="${esc(s)}" ${s === cur ? "selected" : ""}>${s === "all" ? "All subscribers" : "Tag: " + esc(s)}</option>`).join("");
    segCount();
    $("#campaignList").innerHTML = campaigns.length ? campaigns.map(c => `<div class="mini"><span>${esc(c.subject)}<div class="small">${fmtDate(c.created_at)} · ${esc(c.segment)}</div></span><span>${c.recipients} sent ${c.status ? `<span class="pill">${esc(c.status)}</span>` : ""}</span></div>`).join("") : `<p class="small">No campaigns yet.</p>`;
  }
  $("#segment").onchange = segCount;
  // Picking a template fills in its subject and message; "Blank" clears both. Asks first if you've typed your own.
  let lastTemplate = "";
  const isUntouched = f => !f.elements.html.value.trim() ||
    Object.values(TEMPLATES).some(t => t.html === f.elements.html.value && t.subject === f.elements.subject.value);
  $("#template").onchange = e => {
    const f = $("#campaignForm"), t = TEMPLATES[e.target.value];
    if (!isUntouched(f) && !confirm("Replace the subject and message you've written?")) { e.target.value = lastTemplate; return; }
    f.elements.subject.value = t ? t.subject : "";
    f.elements.html.value = t ? t.html : "";
    lastTemplate = e.target.value; preview();
  };
  // Add a picture to a campaign: uploads it (resized) and drops an image line into the message at the cursor
  $("#campImgBtn").onclick = () => $("#campImg").click();
  $("#campImg").onchange = async e => {
    const file = e.target.files[0]; e.target.value = ""; if (!file) return;
    const b = $("#campImgBtn"); b.disabled = true; b.textContent = "Uploading…";
    try {
      const url = await Store.uploadImage(file, "email");
      const ta = $("#campaignForm").elements.html, at = ta.selectionStart ?? ta.value.length;
      const before = ta.value.slice(0, at).replace(/\s*$/, ""), after = ta.value.slice(at).replace(/^\s*/, "");
      const tag = `<img src="${url}" alt="HS Sourced It">`;
      ta.value = (before ? before + "\n\n" : "") + tag + (after ? "\n\n" + after : "\n\n");
      ta.focus(); preview(); toast("Picture added ✓");
    } catch (err) { toast("Couldn't add the picture: " + err.message); }
    finally { b.disabled = false; b.textContent = "+ Add picture"; }
  };
  // The preview updates as you type
  function preview() { $("#preview").srcdoc = fakeUnsub(wrapEmail($("#campaignForm").elements.html.value)); $("#previewSubject").textContent = "Subject: " + ($("#campaignForm").elements.subject.value || "—"); }
  $("#campaignForm").elements.html.oninput = preview;
  $("#campaignForm").elements.subject.oninput = preview;
  $("#campaignForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const segment = $("#segment").value;
    const n = parseInt($("#segCount").textContent, 10) || 0;
    const warn = n > 300 ? `\n\nHeads up: Brevo's free plan sends 300 emails a day, so only about 300 will go today.` : "";
    if (!confirm(`Send "${f.elements.subject.value}" to ${$("#segCount").textContent}?${warn}`)) return;
    try {
      const res = await Store.sendCampaign({ subject: f.elements.subject.value, inner: f.elements.html.value, html: wrapEmail(f.elements.html.value), segment });
      if (res.demo) {
        toast(`Demo: would send to ${res.sent}. Recipient list copied to clipboard.`);
        navigator.clipboard?.writeText(res.emails.join(", ")).catch(() => {});
      } else if (res.limitHit) toast(`Sent ${res.sent} of ${res.total} — Brevo's daily limit was reached.`);
      else toast(`Sent to ${res.sent} subscribers${res.failed ? ` (${res.failed} failed)` : ""}`);
      f.reset(); lastTemplate = ""; preview(); campaigns = await Store.getCampaigns(); renderEmail();
    } catch (err) { toast(err.message); }
  };

  // ---------- activity log ----------
  const fmtTime = d => new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const who = a => a === "system" ? "system" : String(a || "").replace(/@.*/, "@");
  const gbp = v => v == null || v === "" ? "—" : money(v);
  const onoff = v => (v === true || v === "true") ? "on" : "off";
  const FIELD = {
    price: ["price", gbp], family_price: ["friends & family price", gbp], shipping_cost: ["delivery", gbp],
    lead_time: ["wait time", v => v || "—"], badge: ["badge", v => v || "none"], category: ["category", v => v],
    name: ["name", v => v], allow_backorder: ["ordering when out of stock", onoff], active: ["on the site", v => (v ? "shown" : "hidden")],
    status: ["status", v => v], carrier: ["courier", v => v || "—"], tracking_number: ["tracking", v => v || "—"],
    marketing_opt_in: ["marketing", onoff], tags: ["tags", v => (v || []).join(", ") || "none"], phone: ["phone", v => v || "—"],
    order_count: ["orders", v => v], total_spent: ["total spent", gbp], refunded_amount: ["refunded", gbp], welcome_code: ["welcome code", v => v || "—"],
    title: ["title", v => v], published: ["on the site", v => (v ? "shown" : "hidden")], max_qty: ["max items", v => v],
    expires_at: ["expires", v => (v ? fmtDate(v) : "never")],
    item: ["item", v => v], website: ["website", v => v || "—"], bought_on: ["date bought", v => (v ? fmtDate(v) : "—")]
  };
  const QUIET = ["review_token", "review_requested_at", "shipped_at", "created_at", "welcome_sent_at", "welcome_code_expires_at", "welcome_code_failed_at", "reserved_until", "stripe_session_id", "used_at", "image"];
  function describe(a) {
    if (a.action === "event") return a.summary;
    const c = a.changes || {}, t = a.table_name;
    const noun = { products: "product", orders: "order", customers: "customer", offers: "friends & family offer", site_pages: "page", customer_messages: "message", reviews: "review", expenses: "expense" }[t] || t;
    if (a.action === "insert") {
      if (t === "orders") return `Order placed and paid · ${gbp(c.total)} · ${c.customer_email || ""}`;
      if (t === "customers") return c.marketing_opt_in ? "Joined the mailing list" : "New customer";
      if (t === "offers") return `Offer created for ${c.email} · ${gbp(c.price)}`;
      if (t === "customer_messages") return `Message sent to customer: "${c.subject || ""}"`;
      if (t === "reviews") return `Review left · ${c.rating}★${c.name ? " by " + c.name : ""}`;
      if (t === "expenses") return `Expense added · ${gbp(c.price)}`;
      return `Added ${noun}`;
    }
    if (a.action === "delete") return t === "reviews" ? `Deleted a ${c.rating}★ review${c.name ? " by " + c.name : ""}` : t === "expenses" ? `Deleted expense · ${gbp(c.price)}` : `Deleted ${noun}`;
    const parts = [];
    for (const [k, [from, to]] of Object.entries(c)) {
      if (k === "sizes") {
        const keys = new Set([...Object.keys(from || {}), ...Object.keys(to || {})]);
        keys.forEach(sz => {
          const x = (from || {})[sz], y = (to || {})[sz];
          if (x === y) return;
          parts.push(x == null ? `added size ${sz} (${y})` : y == null ? `removed size ${sz}` : `${sz} stock ${x} → ${y}`);
        });
      } else if (k === "welcome_sent_at") { if (to) parts.push("welcome email sent"); }
      else if (k === "welcome_code_failed_at") { if (to) parts.push("welcome code didn't generate"); }
      else if (k === "image") parts.push("photo changed");
      else if (k === "description") parts.push("description edited");
      else if (k === "notes") parts.push("notes edited");
      else if (k === "body") parts.push("wording edited");
      else if (FIELD[k]) { const [label, f] = FIELD[k]; parts.push(`${label} ${f(from)} → ${f(to)}`); }
      else if (!QUIET.includes(k)) parts.push(`${k.replace(/_/g, " ")} changed`);
    }
    return parts.join(" · ") || "Updated";
  }
  const GROUP = t => ["products", "orders", "customers", "offers"].includes(t) ? t : "other";
  let activity = [], activityLoaded = false;
  async function loadActivity(force) {
    if (activityLoaded && !force) return renderActivity();
    try { activity = await Store.getActivity(); activityLoaded = true; renderActivity(); }
    catch (err) { $("#actList").innerHTML = `<p class="small">Couldn't load the activity log: ${esc(err.message)}</p>`; }
  }
  function renderActivity() {
    const f = $("#actFilter").value, term = $("#actSearch").value.trim().toLowerCase();
    const rows = activity.map(a => ({ a, text: describe(a) }))
      .filter(({ a, text }) => (!f || GROUP(a.table_name) === f) &&
        (!term || term.split(/\s+/).every(w => [a.label, a.actor, text, a.record_id].join(" ").toLowerCase().includes(w))));
    $("#actList").innerHTML = rows.length ? rows.map(({ a, text }) => {
      const link = a.table_name === "orders" ? `data-goto="${esc(a.record_id)}"` : a.table_name === "products" && a.action !== "delete" ? `data-goprod="${esc(a.record_id)}"` : "";
      return `<div class="act-row"><span class="act-time">${fmtTime(a.at)}</span><span class="act-who">${esc(who(a.actor))}</span>
        <span class="act-what">${link ? `<button type="button" class="link" ${link}>${esc(a.label || a.record_id)}</button>` : `<strong>${esc(a.label || a.record_id)}</strong>`} <span class="small">${esc(text)}</span></span></div>`;
    }).join("") : `<p class="small">${Store.live ? (activity.length ? "Nothing matches." : "No activity yet — changes will appear here from now on.") : "The activity log works on the live shop."}</p>`;
  }
  $("#actFilter").onchange = renderActivity;
  $("#actSearch").oninput = renderActivity;
  $("#actList").addEventListener("click", e => {
    const o = e.target.closest("[data-goto]"); if (o) return goToOrder(o.dataset.goto);
    const p = e.target.closest("[data-goprod]"); if (p) { goTab("stock"); editProduct(p.dataset.goprod); }
  });
  // Order history (for disputes): status changes, emails and messages for one order
  async function openHistory(id) {
    const o = orders.find(x => x.id === id);
    $("#histFor").textContent = `${id}${o ? ` · ${o.customer_name || ""} ${o.customer_email ? "· " + o.customer_email : ""} · ${money(o.total)}` : ""}`;
    $("#histList").innerHTML = `<p class="small">Loading…</p>`;
    open("#histView");
    try {
      const rows = await Store.getOrderHistory(id);
      $("#histList").innerHTML = rows.length ? `<ol class="hist">${rows.map(a => `<li><span class="act-time">${fmtTime(a.at)}</span> ${esc(describe(a))} <span class="small">· ${esc(who(a.actor))}</span></li>`).join("")}</ol>`
        : `<p class="small">No history recorded for this order. Orders placed before the activity log was switched on only show their current status.</p>`;
    } catch (err) { $("#histList").innerHTML = `<p class="small">Couldn't load history: ${esc(err.message)}</p>`; }
  }
  $("#ordersTable").addEventListener("click", e => { const b = e.target.closest("[data-hist]"); if (b) openHistory(b.dataset.hist); });

  // ---------- vouchers (one-use money-off codes, made in Stripe by the vouchers function) ----------
  const vStatus = v => v.used_at ? "used" : v.cancelled_at ? "cancelled" : new Date(v.expires_at) < new Date() ? "expired" : "unused";
  const pounds = n => "£" + (Number(n) % 1 ? Number(n).toFixed(2) : Number(n));
  function renderVouchers() {
    const term = $("#vchSearch").value.trim().toLowerCase(), f = $("#vchFilter").value;
    const list = vouchers.filter(v => {
      const st = vStatus(v);
      if (f === "unused" && st !== "unused") return false;
      if (f === "used" && st !== "used") return false;
      if (f === "expired" && !(st === "expired" || st === "cancelled")) return false;
      return !term || [v.code, v.note, v.sent_to, v.order_id].join(" ").toLowerCase().includes(term);
    });
    const label = { unused: "Unused", used: "Used", expired: "Expired", cancelled: "Cancelled" };
    $("#vchTable").innerHTML = `<thead><tr><th>Code</th><th>Value</th><th>Expires</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>` +
      (list.length ? list.map(v => { const st = vStatus(v); return `<tr class="vc vc-${st}">
        <td class="vc-code"><strong class="mono">${esc(v.code)}</strong></td>
        <td class="vc-val">${pounds(v.amount)} off${Number(v.min_spend) > 0 ? `<div class="small">over ${pounds(v.min_spend)}</div>` : ""}</td>
        <td class="vc-exp small">${fmtDate(v.expires_at)}</td>
        <td class="vc-st"><span class="pill pill-${st}">${label[st]}</span>${st === "used" && v.order_id ? ` <button type="button" class="link small" data-goto="${esc(v.order_id)}">${esc(v.order_id)}</button>` : ""}
          ${v.sent_to ? `<div class="small">Sent to ${esc(v.sent_to)}</div>` : ""}</td>
        <td class="vc-note small">${esc(v.note || "")}</td>
        <td class="vc-act">${st === "unused" ? `<button type="button" class="btn btn-ghost btn-sm" data-vcopy="${esc(v.code)}">Copy</button>
          <button type="button" class="btn btn-ghost btn-sm" data-vmail="${esc(v.code)}">Email</button>
          <button type="button" class="link small danger" data-vcancel="${esc(v.code)}">Cancel</button>` : ""}</td></tr>`; }).join("")
      : `<tr><td colspan="6" class="small">${vouchers.length ? "No vouchers match." : "No vouchers yet — make some above."}</td></tr>`) + "</tbody>";
  }
  $("#vchSearch").oninput = renderVouchers;
  $("#vchFilter").onchange = renderVouchers;
  { const d = new Date(Date.now() + 30 * 86400000); $("#vchForm").elements.expires_on.value = d.toISOString().slice(0, 10); }
  $("#vchForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target, btn = $("#vchMake");
    const body = { action: "create", amount: f.elements.amount.value, count: f.elements.count.value, expires_on: f.elements.expires_on.value,
      min_spend: f.elements.min_spend.value || 0, note: f.elements.note.value.trim() };
    const n = Number(body.count);
    if (!confirm(`Make ${n} voucher${n > 1 ? "s" : ""} for ${pounds(body.amount)} off, each usable once, expiring ${fmtDate(body.expires_on)}?`)) return;
    btn.disabled = true; btn.textContent = "Making…";
    try {
      const res = await Store.voucherAction(body);
      vouchers = await Store.getVouchers(); $("#vchFilter").value = ""; $("#vchSearch").value = ""; renderVouchers();
      f.elements.note.value = "";
      toast(`${n} voucher${n > 1 ? "s" : ""} made${res.demo ? " (demo — not in Stripe)" : ""}: ${(res.vouchers || []).map(v => v.code).join(", ")}`);
    } catch (err) { toast(err.message); }
    btn.disabled = false; btn.textContent = "Make vouchers";
  };
  let vchMailing = null;
  $("#vchTable").addEventListener("click", async e => {
    const g = e.target.closest("[data-goto]"); if (g) return goToOrder(g.dataset.goto);
    const c = e.target.closest("[data-vcopy]");
    if (c) { try { await navigator.clipboard.writeText(c.dataset.vcopy); toast(`Copied ${c.dataset.vcopy}`); } catch { prompt("Copy this code:", c.dataset.vcopy); } return; }
    const m = e.target.closest("[data-vmail]");
    if (m) { vchMailing = m.dataset.vmail; $("#vchEmailForm").reset(); $("#vchEmailCode").textContent = vchMailing; open("#vchEmail"); return; }
    const x = e.target.closest("[data-vcancel]"); if (!x) return;
    if (!confirm(`Cancel ${x.dataset.vcancel}? It will stop working straight away.`)) return;
    try { const res = await Store.voucherAction({ action: "cancel", code: x.dataset.vcancel }); Object.assign(vouchers.find(v => v.code === x.dataset.vcancel), res.voucher || { cancelled_at: new Date().toISOString() }); renderVouchers(); toast("Voucher cancelled"); }
    catch (err) { toast(err.message); }
  });
  $("#vchEmailForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target, btn = f.querySelector(".btn-accent");
    btn.disabled = true;
    try {
      const res = await Store.voucherAction({ action: "email", code: vchMailing, email: f.elements.email.value.trim(), name: f.elements.name.value.trim(), message: f.elements.message.value.trim() });
      Object.assign(vouchers.find(v => v.code === vchMailing), res.voucher || {});
      close("#vchEmail"); renderVouchers(); toast(res.demo ? "Saved (demo — email not sent)" : `Voucher emailed to ${f.elements.email.value.trim()} ✓`);
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  };

  // ---------- reviews ----------
  const stars = n => "★★★★★".slice(0, n) + "☆☆☆☆☆".slice(0, 5 - n);
  function renderReviews() {
    const term = $("#revSearch").value.trim().toLowerCase(), f = $("#revFilter").value;
    const pname = id => (products.find(p => p.id === id) || {}).name || id;
    const list = reviews.filter(r => (!f || (f === "low" ? r.rating <= 3 : r.rating === Number(f))) &&
      (!term || term.split(/\s+/).every(w => [pname(r.product_id), r.name, r.body, r.order_id].join(" ").toLowerCase().includes(w))));
    const avg = reviews.length ? (reviews.reduce((a, r) => a + r.rating, 0) / reviews.length).toFixed(1) : "–";
    $("#revList").innerHTML = (reviews.length ? `<p class="small">${reviews.length} review${reviews.length === 1 ? "" : "s"} · average ${avg} ★</p>` : "") +
      (list.length ? list.map(r => `<div class="rev-row">
        <div class="rev-top"><span class="rev-stars">${stars(r.rating)}</span> <strong>${esc(pname(r.product_id))}</strong></div>
        ${r.body ? `<div class="rev-body">${esc(r.body)}</div>` : ""}
        <div class="small">${esc(r.name || "Anonymous")} · ${fmtDate(r.created_at)}${r.order_id ? ` · <button type="button" class="link small" data-goto="${esc(r.order_id)}">${esc(r.order_id)}</button>` : ""}
          · <button type="button" class="link small danger" data-delrev="${esc(r.id)}">Delete</button></div></div>`).join("")
      : `<p class="small">${reviews.length ? "No reviews match." : "No reviews yet. They come in after you mark orders delivered."}</p>`);
  }
  $("#revSearch").oninput = renderReviews;
  $("#revFilter").onchange = renderReviews;
  $("#revList").addEventListener("click", async e => {
    const o = e.target.closest("[data-goto]"); if (o) return goToOrder(o.dataset.goto);
    const d = e.target.closest("[data-delrev]"); if (!d) return;
    if (!confirm("Delete this review? It will be removed from the shop and can't be brought back.")) return;
    try { await Store.deleteReview(d.dataset.delrev); reviews = reviews.filter(r => r.id !== d.dataset.delrev); renderReviews(); renderOrders(); toast("Review deleted"); }
    catch (err) { toast(err.message); }
  });

  // ---------- expenses (spending, for profit — not shop stock) ----------
  function renderExpenses() {
    const term = $("#expSearch").value.trim().toLowerCase();
    const list = expenses.filter(x => !term || term.split(/\s+/).every(w => [x.item, x.website, x.notes].join(" ").toLowerCase().includes(w)));
    const month = new Date().toISOString().slice(0, 7), year = month.slice(0, 4);
    const sum = arr => arr.reduce((a, x) => a + Number(x.price || 0), 0);
    $("#expTotals").innerHTML = [["This month", sum(expenses.filter(x => (x.bought_on || "").startsWith(month)))],
      ["This year", sum(expenses.filter(x => (x.bought_on || "").startsWith(year)))], ["All time", sum(expenses)]]
      .map(([l, v]) => `<div class="kpi"><div class="label">${l}</div><div class="val">${money(v)}</div></div>`).join("");
    const site = w => !w ? "" : /^https?:\/\//i.test(w) ? `<a href="${esc(w)}" target="_blank" rel="noopener">${esc(w.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0])}</a>` : esc(w);
    $("#expTable").innerHTML = `<thead><tr><th>Date</th><th>Item</th><th>Price</th><th>Website</th><th>Notes</th></tr></thead><tbody>` +
      (list.length ? list.map(x => `<tr class="click ec" data-exp="${esc(x.id)}">
        <td class="ec-date">${fmtDate(x.bought_on)}</td><td class="ec-item"><strong>${esc(x.item)}</strong></td><td class="ec-price">${money(x.price)}</td>
        <td class="ec-site">${site(x.website)}</td><td class="ec-notes small">${esc(x.notes)}</td></tr>`).join("")
      : `<tr><td colspan="5" class="small">${term ? "Nothing matches." : "Nothing logged yet. Tap + Add expense when you buy stock."}</td></tr>`) + "</tbody>";
  }
  $("#expSearch").oninput = renderExpenses;
  let expEditing = null;
  function editExpense(id) {
    expEditing = id ? expenses.find(x => x.id === id) : null;
    const f = $("#expForm"); f.reset();
    $("#expTitle").textContent = expEditing ? "Edit expense" : "Add expense";
    f.elements.item_name.value = expEditing ? expEditing.item : "";
    f.elements.price.value = expEditing ? Number(expEditing.price).toFixed(2) : "";
    f.elements.bought_on.value = expEditing ? expEditing.bought_on : new Date().toISOString().slice(0, 10);
    f.elements.website.value = expEditing ? expEditing.website : "";
    f.elements.notes.value = expEditing ? expEditing.notes : "";
    $("#expDelete").hidden = !expEditing;
    open("#expEditor"); if (!expEditing) f.elements.item_name.focus();
  }
  $("#addExpense").onclick = () => editExpense(null);
  $("#expTable").addEventListener("click", e => { if (e.target.closest("a")) return; const r = e.target.closest("[data-exp]"); if (r) editExpense(r.dataset.exp); });
  $("#expForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const row = { id: expEditing && expEditing.id, item: f.elements.item_name.value.trim(), price: f.elements.price.value,
      bought_on: f.elements.bought_on.value, website: f.elements.website.value.trim(), notes: f.elements.notes.value.trim() };
    try { await Store.saveExpense(row); expenses = await Store.getExpenses(); close("#expEditor"); renderExpenses(); renderDashboard(); toast("Expense saved"); }
    catch (err) { toast(err.message); }
  };
  $("#expDelete").onclick = async () => {
    if (!expEditing || !confirm(`Delete "${expEditing.item}" (${money(expEditing.price)})?`)) return;
    try { await Store.deleteExpense(expEditing.id); expenses = expenses.filter(x => x.id !== expEditing.id); close("#expEditor"); renderExpenses(); renderDashboard(); toast("Expense deleted"); }
    catch (err) { toast(err.message); }
  };

  // ---------- settings ----------
  // ---------- Terms page editor (Settings) ----------
  let termsLoaded = false;
  async function loadTermsEditor() {
    if (termsLoaded) return;
    const f = $("#pageForm");
    try {
      const page = await Store.getPage("terms");
      const d = (window.DEFAULT_PAGES || {}).terms || { title: "Terms of sale", body: "" };
      f.elements.title.value = page ? page.title : d.title;
      f.elements.body.value = page ? page.body : d.body;
      f.elements.published.checked = !!(page && page.published);
      $("#pageStatus").textContent = page ? `Last saved ${fmtDate(page.updated_at)} · ${page.published ? "showing on the site" : "not on the site yet"}` : "Not saved yet — this is the draft wording. Fill in the [bracketed] parts before showing it on the site.";
      termsLoaded = true;
    } catch (err) { $("#pageStatus").textContent = "Couldn't load the Terms page: " + err.message; }
  }
  $("#pagePreviewBtn").onclick = () => {
    const f = $("#pageForm"), box = $("#pagePreview");
    box.innerHTML = `<h2>${esc(f.elements.title.value)}</h2>` + renderMarkdown(f.elements.body.value);
    box.hidden = false; box.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("#pageForm").onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = $("#pageSave");
    if (f.elements.published.checked && /\[[^\]]+\]/.test(f.elements.body.value) &&
        !confirm("The wording still has [bracketed] gaps to fill in. Show it on the site anyway?")) return;
    b.disabled = true; b.textContent = "Saving…";
    try {
      const saved = await Store.savePage({ slug: "terms", title: f.elements.title.value.trim(), body: f.elements.body.value, published: f.elements.published.checked });
      $("#pageStatus").textContent = `Last saved ${fmtDate(saved.updated_at)} · ${saved.published ? "showing on the site" : "not on the site yet"}`;
      toast("Terms page saved ✓");
    } catch (err) { toast(err.message); }
    finally { b.disabled = false; b.textContent = "Save"; }
  };

  $("#backupBtn").onclick = async () => {
    const data = await Store.exportAll();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    a.download = `hs-sourced-it-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  };
  $("#resetDemo").onclick = () => { if (confirm("Reset all demo data?")) { Store.resetDemo(); location.reload(); } };

  window.addEventListener("email-templates-ready", () => { if (orders.length) renderOrders(); });
  boot();
})();
