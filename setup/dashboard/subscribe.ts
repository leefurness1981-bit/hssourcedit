// @ts-nocheck
// subscribe — single-file version for the Supabase dashboard editor (generated from supabase/functions/subscribe).
import { createClient } from "npm:@supabase/supabase-js@2";
import Stripe from "npm:stripe@16";

// ---------- shared: email helpers ----------
// Email sending + shared helpers for all functions.
// Marketing (welcome, campaigns) always goes through Brevo.
// Order emails go through Brevo too — unless RESEND_API_KEY is set,
// in which case they use Resend so a big campaign can never use up the
// Brevo daily allowance and block a customer's receipt.

const env = (k: string, d = "") => Deno.env.get(k) ?? d;

const SITE_URL = env("SITE_URL", "https://example.com/").replace(/\/?$/, "/");
const LOGO_URL = SITE_URL + "images/logo.png";
const FROM_NAME = env("EMAIL_FROM_NAME", "HS Sourced It");
const FROM_ORDERS = env("EMAIL_FROM_ORDERS", "orders@example.com");
const FROM_MARKETING = env("EMAIL_FROM_MARKETING", FROM_ORDERS);
const REPLY_TO = env("REPLY_TO", FROM_ORDERS);
/** Where "new order" alerts go (defaults to the shop inbox). Comma-separate for several addresses. */
/** The shop's main inbox (hello@) — personal messages to customers are sent from here. */
const SHOP_INBOX = REPLY_TO;
const ORDER_NOTIFY_TO = env("ORDER_NOTIFY_TO", REPLY_TO).split(",").map((s) => s.trim()).filter(Boolean);
const BREVO_KEY = env("BREVO_API_KEY");
const RESEND_KEY = env("RESEND_API_KEY");

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

const cors = {
  "Access-Control-Allow-Origin": env("SITE_ORIGIN", "*"),
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

/** Plain-text version of an HTML email (sent alongside the HTML — helps spam filters trust it). */
function htmlToText(html: string): string {
  const decode = (t: string) => t
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&pound;/g, "£");
  let t = html
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<div style="display:none[\s\S]*?<\/div>/i, "")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "$1\n")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
      const label = decode(inner.replace(/<[^>]+>/g, "").trim());
      return !label || label === href ? href : `${label}: ${href}`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h1|h2|h3|div|tr|table)>/gi, "\n\n")
    .replace(/<\/td>/gi, "  ")
    .replace(/<[^>]+>/g, "");
  t = decode(t).split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

type Mail = {
  to: string; name?: string; subject: string; html: string; replyTo?: string; from?: string;
  kind: "marketing" | "transactional"; headers?: Record<string, string>; tags?: string[];
};

class SendLimitError extends Error {}

/** Send one email. Throws SendLimitError when the provider's daily/monthly limit is hit. */
async function sendEmail(m: Mail): Promise<void> {
  const useResend = m.kind === "transactional" && RESEND_KEY;
  const from = m.from || (m.kind === "marketing" ? FROM_MARKETING : FROM_ORDERS);

  if (useResend) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${FROM_NAME} <${from}>`, to: m.to, reply_to: m.replyTo || REPLY_TO, subject: m.subject, html: m.html, text: htmlToText(m.html), headers: m.headers }),
    });
    if (res.status === 429) throw new SendLimitError("Resend sending limit reached");
    if (!res.ok) throw new Error(`Resend: ${await res.text()}`);
    return;
  }

  if (!BREVO_KEY) throw new Error("BREVO_API_KEY is not set");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": BREVO_KEY, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: FROM_NAME, email: from },
      to: [{ email: m.to, ...(m.name ? { name: m.name } : {}) }],
      replyTo: m.replyTo ? { email: m.replyTo } : { email: REPLY_TO, name: FROM_NAME },
      subject: m.subject, htmlContent: m.html, textContent: htmlToText(m.html), headers: m.headers, tags: m.tags,
    }),
  });
  if (res.ok) return;
  const text = await res.text();
  if (res.status === 429 || /limit|quota|credits/i.test(text)) throw new SendLimitError("Brevo daily sending limit reached");
  throw new Error(`Brevo: ${text}`);
}

/** Add / update a contact in Brevo (optional — only if BREVO_LIST_ID is set). */
async function syncBrevoContact(email: string, name = "", subscribed = true) {
  const listId = Number(env("BREVO_LIST_ID", "0"));
  if (!BREVO_KEY || !listId) return;
  await fetch("https://api.brevo.com/v3/contacts", {
    method: "POST",
    headers: { "api-key": BREVO_KEY, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      email, updateEnabled: true, emailBlacklisted: !subscribed,
      attributes: name ? { FIRSTNAME: name.split(" ")[0] } : {},
      ...(subscribed ? { listIds: [listId] } : { unlinkListIds: [listId] }),
    }),
  }).catch(console.error);
}

/** Signed unsubscribe link for marketing emails. */
async function unsubscribeUrl(email: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("UNSUBSCRIBE_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(email.toLowerCase()));
  const t = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return `${env("SUPABASE_URL")}/functions/v1/unsubscribe?e=${encodeURIComponent(email.toLowerCase())}&t=${t}`;
}

/** Marketing email with unsubscribe link + one-click unsubscribe headers (needed by Gmail/Yahoo). */
async function sendMarketing(to: string, name: string, subject: string, html: string, tags: string[] = []) {
  const link = await unsubscribeUrl(to);
  await sendEmail({
    to, name, subject, kind: "marketing", tags,
    html: html.replace("{{unsubscribe}}", `<a href="${link}" style="color:#999">Unsubscribe</a>`),
    headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
}

/** Returns the admin's email, or null if the caller isn't a signed-in admin. */
async function requireAdmin(req: Request): Promise<string | null> {
  const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
  const { data: { user } } = await db.auth.getUser(jwt);
  if (!user?.email) return null;
  const { data } = await db.from("admins").select("email").ilike("email", user.email).maybeSingle();
  return data ? user.email : null;
}

// ---------- Activity log helpers (audit_log table, see migration 0009) ----------
/** Record something that isn't a table change, e.g. an email being sent. Never throws. */
async function logEvent(table: string, recordId: string, label: string, summary: string, details: Record<string, unknown> = {}, actor = "system") {
  try { await db.from("audit_log").insert({ actor, table_name: table, record_id: recordId, label, action: "event", summary, changes: details }); }
  catch (e) { console.error("logEvent failed", e); }
}
/** Changes made by these server functions are logged as 'system'; when an admin asked for them, put their email on the rows just written. */
async function claimAudit(table: string, recordId: string, actor: string | null) {
  if (!actor) return;
  try {
    await db.from("audit_log").update({ actor }).eq("table_name", table).eq("record_id", recordId).eq("actor", "system")
      .gte("at", new Date(Date.now() - 60000).toISOString());
  } catch (e) { console.error("claimAudit failed", e); }
}

// ---------- shared: email designs ----------
// =========================================================
// HS Sourced It — email designs
// One file used by BOTH the server (to send) and the admin page (to preview).
// Edit wording here. Keep styles inline — email apps ignore <style> tags.
// =========================================================

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
const money = (n) => "£" + Number(n || 0).toFixed(2);
const first = (name) => (name || "").trim().split(/\s+/)[0] || "";

const C = {
  bg: "#000000", card: "#111111", line: "#2a2a2a", text: "#f5f5f5", muted: "#9a9a9a",
  font: "Arial, Helvetica, sans-serif", serif: "Georgia, 'Times New Roman', serif",
};

function button(href, label) {
  // Outlined button: a white border + white text survives email apps (e.g. Gmail dark mode)
  // that recolour or strip solid button backgrounds.
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr><td style="border:2px solid #ffffff;border-radius:3px">
    <a href="${esc(href)}" style="display:inline-block;padding:14px 26px;font-family:${C.font};font-size:14px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:3px">${esc(label)}</a>
  </td></tr></table>`;
}

function heading(text) {
  return `<h1 style="margin:0 0 14px;font-family:${C.font};font-size:30px;line-height:1.1;font-weight:900;letter-spacing:.5px;text-transform:uppercase;color:${C.text}">${text}</h1>`;
}

function p(text, extra = "") {
  return `<p style="margin:0 0 14px;font-family:${C.font};font-size:15px;line-height:1.6;color:#d6d6d6;${extra}">${text}</p>`;
}

function itemsTable(items, total) {
  const rows = (items || []).map((i) => `<tr>
      <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${C.font};font-size:14px;color:${C.text}">${esc(i.qty)}× ${esc(i.name)}<br><span style="color:${C.muted};font-size:12px">${/^Top /.test(i.size || "") ? "" : "Size "}${esc(i.size)}</span>${i.backorder ? `<br><span style="color:${C.text};font-size:12px;font-weight:bold">Ships in ${esc(i.lead_time || "5–8 business days")}</span>` : ""}</td>
      <td align="right" style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${C.font};font-size:14px;color:${C.text};white-space:nowrap">${money(i.price * i.qty)}</td></tr>`).join("");
  const tot = total != null ? `<tr><td style="padding:12px 0 0;font-family:${C.font};font-size:15px;font-weight:bold;color:${C.text}">Total paid</td>
      <td align="right" style="padding:12px 0 0;font-family:${C.font};font-size:15px;font-weight:bold;color:${C.text}">${money(total)}</td></tr>` : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 18px">${rows}${tot}</table>`;
}

/** Outer frame: logo header + card + footer. `footer` may contain {{unsubscribe}}. */
function layout({ body, shopUrl, logoUrl, preheader = "", footer = "" }) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>HS Sourced It</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:28px 14px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td align="center" style="padding:0 0 18px"><a href="${esc(shopUrl)}"><img src="${esc(logoUrl)}" width="300" alt="HS SOURCED IT" style="display:block;width:300px;max-width:80%;height:auto;border:0;color:#fff;font-family:${C.serif};font-size:26px;font-weight:bold"></a></td></tr>
    <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:6px;padding:32px 28px;font-family:${C.font};font-size:15px;line-height:1.6;color:#d6d6d6">${body}</td></tr>
    <tr><td align="center" style="padding:20px 10px;font-family:${C.font};font-size:12px;line-height:1.6;color:#777">
      HS Sourced It · <a href="${esc(shopUrl)}" style="color:#999">Visit the shop</a>${footer ? "<br>" + footer : ""}
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

/** Welcome email sent when someone joins the list. */
/** @param {{ name?: string, code?: string, percent?: number, expiresAt?: Date | string | null, existing?: boolean, shopUrl: string, logoUrl: string }} o */
function welcomeEmail({ name, code, percent = 5, expiresAt = null, existing = false, shopUrl, logoUrl }) {
  const hi = first(name) ? `Welcome, ${esc(first(name))}.` : "Welcome in.";
  const by = expiresAt ? new Date(expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
  const intro = existing
    ? `${first(name) ? `Hi ${esc(first(name))} — t` : "T"}hanks for being on the list. Here's your own code for <strong style="color:#fff">${esc(percent)}% off your first order</strong>:`
    : `As promised, here's <strong style="color:#fff">${esc(percent)}% off your first order</strong>:`;
  const body = `
    ${heading(existing ? "Your personal code." : "You're on the list.")}
    ${existing ? "" : p(`${hi} You'll be first to hear about new drops, restocks and members-only deals — before anyone else.`)}
    ${code ? `${p(intro)}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 6px"><tr>
      <td align="center" style="border:2px dashed #ffffff;border-radius:4px;padding:18px;font-family:${C.font};font-size:26px;font-weight:900;letter-spacing:3px;color:#ffffff">${esc(code)}</td></tr></table>
    ${p(`Enter it at checkout. It's just for you and works once${by ? ` — use it by ${esc(by)}` : ""}.`, `font-size:13px;color:${C.muted};text-align:center`)}`
    : p(`Your code for <strong style="color:#fff">${esc(percent)}% off your first order</strong> didn't come through this time. Just reply to this email and we'll send it straight over.`)}
    ${button(shopUrl, "Shop now")}
    ${p("Got a question or looking for something specific? Just reply to this email — it comes straight to us.")}`;
  return {
    subject: existing ? `Your ${percent}% off code for HS Sourced It` : `Welcome to HS Sourced It — here's ${percent}% off`,
    html: layout({ body, shopUrl, logoUrl, preheader: `Your ${percent}% off code is inside.`,
      footer: `You're receiving this because you signed up at HS Sourced It. {{unsubscribe}}` }),
  };
}

/** Sent automatically when Stripe confirms payment. */
function orderConfirmedEmail({ orderId, name, items, total, address, shopUrl, logoUrl }) {
  const body = `
    ${heading("Order locked in.")}
    ${p(`Cheers${first(name) ? " " + esc(first(name)) : ""} — we've got your order and we're getting it ready.`)}
    ${p(`Order <strong style="color:#fff">${esc(orderId)}</strong>`, `margin-bottom:4px`)}
    ${itemsTable(items, total)}
    ${address ? p(`<strong style="color:#fff">Delivering to</strong><br>${esc(address)}`) : ""}
    ${(items || []).some((i) => i.backorder) ? p("Some items in your order are being sourced for you and will ship within the time shown. If your order has in-stock items too, we'll send everything together.") : ""}
    ${p("We'll email you again with tracking as soon as it's on its way.")}
    ${p("Any problems? Just reply to this email.", `color:${C.muted};font-size:13px`)}`;
  return { subject: `Order ${orderId} confirmed 🔥`, html: layout({ body, shopUrl, logoUrl, preheader: "We've got your order." }) };
}

const CARRIERS = {
  // Royal Mail's own recommended link format (royalmail.com › linking our website): opens with the number filled in
  "Royal Mail": (n) => `https://www.royalmail.com/portal/rm/track?trackNumber=${encodeURIComponent(n)}`,
  "Evri": (n) => `https://www.evri.com/track/parcel/${encodeURIComponent(n)}`,
  "DPD": (n) => `https://track.dpd.co.uk/parcels/${encodeURIComponent(n)}`,
  "DHL": (n) => `https://www.dhl.com/gb-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}`,
  "UPS": (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}`,
  "Parcelforce": (n) => `https://www.parcelforce.com/portal/pw/track?trackNumber=${encodeURIComponent(n)}`,
  "Yodel": (n) => `https://www.yodel.co.uk/tracking/${encodeURIComponent(n)}`,
};
const CARRIER_NAMES = [...Object.keys(CARRIERS), "Other"];
function trackingUrl(carrier, number) {
  return number && CARRIERS[carrier] ? CARRIERS[carrier](number.trim()) : "";
}

/** Sent when you mark an order as Shipped in admin. */
function orderShippedEmail({ orderId, name, items, carrier, trackingNumber, shopUrl, logoUrl }) {
  const url = trackingUrl(carrier, trackingNumber);
  const body = `
    ${heading("It's on its way.")}
    ${p(`Good news${first(name) ? " " + esc(first(name)) : ""} — order <strong style="color:#fff">${esc(orderId)}</strong> has left us${carrier && carrier !== "Other" ? ` with <strong style="color:#fff">${esc(carrier)}</strong>` : ""}.`)}
    ${trackingNumber ? p(`Tracking number: <strong style="color:#fff">${esc(trackingNumber)}</strong>`) : ""}
    ${url ? button(url, "Track your parcel") : ""}
    ${itemsTable(items)}
    ${p("Questions about delivery? Just reply to this email.", `color:${C.muted};font-size:13px`)}`;
  return { subject: `Your order ${orderId} is on its way 📦`, html: layout({ body, shopUrl, logoUrl, preheader: "Tracking details inside." }) };
}

/** A money-off voucher emailed from Admin › Vouchers. */
function voucherEmail({ name, code, amount, minSpend = 0, expiresAt, message = "", shopUrl, logoUrl }) {
  const pounds = "£" + Number(amount).toFixed(Number(amount) % 1 ? 2 : 0);
  const by = new Date(expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const rules = [`Works once`, `use it by ${by}`, ...(Number(minSpend) > 0 ? [`on orders over £${Number(minSpend).toFixed(Number(minSpend) % 1 ? 2 : 0)}`] : [])].join(" · ");
  const body = `
    ${heading(`${pounds} off, on us.`)}
    ${p(`${first(name) ? `Hi ${esc(first(name))} — h` : "H"}ere's a voucher for <strong style="color:#fff">${pounds} off</strong> your next order at HS Sourced It.`)}
    ${message ? p(esc(message).replace(/\n/g, "<br>")) : ""}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 6px"><tr>
      <td align="center" style="border:2px dashed #ffffff;border-radius:4px;padding:18px;font-family:${C.font};font-size:26px;font-weight:900;letter-spacing:3px;color:#ffffff">${esc(code)}</td></tr></table>
    ${p(`Enter the code at checkout (tap "Add promotion code"). ${esc(rules)}.`, `font-size:13px;color:${C.muted};text-align:center`)}
    ${button(shopUrl, "Shop now")}
    ${p("Any questions? Just reply to this email — it comes straight to us.")}`;
  return { subject: `Your ${pounds} HS Sourced It voucher`, html: layout({ body, shopUrl, logoUrl, preheader: `${pounds} off your next order — code inside.` }) };
}

/** Sent when an order is marked delivered: a private link to review what they bought. */
function reviewRequestEmail({ orderId, name, items, url, shopUrl, logoUrl }) {
  const names = [...new Set((items || []).map((i) => i.name))];
  const body = `
    ${heading("How did we do?")}
    ${p(`Hi${first(name) ? " " + esc(first(name)) : ""} — your order <strong style="color:#fff">${esc(orderId)}</strong> should be with you now. We hope you love it.`)}
    ${p(`Got a minute to leave a quick review of ${names.length === 1 ? `the <strong style="color:#fff">${esc(names[0])}</strong>` : "what you bought"}? It goes up on the website and really helps other people decide.`)}
    ${button(url, "Leave a review")}
    ${p("It only takes a few taps — pick a star rating and add a comment if you like. Any problem with your order? Just reply to this email instead.", `color:${C.muted};font-size:13px`)}`;
  return { subject: "How's your order? Leave a quick review ⭐", html: layout({ body, shopUrl, logoUrl, preheader: "Tell us what you think — it takes a minute." }) };
}

/** Wraps a campaign written in admin. `inner` is HTML; SHOP_URL inside it is replaced. */
function campaignEmail({ inner, shopUrl, logoUrl, preheader = "" }) {
  let src = String(inner).replace(/\r/g, "").trim();
  // Plain text typed without HTML: blank line = new paragraph, single line break kept
  if (!/<(p|h[1-6]|ul|ol|div|table|br)\b/i.test(src)) {
    src = src.split(/\n{2,}/).map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`).join("\n");
  }
  const body = src
    .replaceAll("SHOP_URL", shopUrl)
    .replace(/<h2>/g, `<h2 style="margin:0 0 12px;font-family:${C.font};font-size:22px;line-height:1.2;font-weight:900;color:${C.text}">`)
    .replace(/<li>/g, `<li style="margin:0 0 6px;font-family:${C.font};font-size:15px;line-height:1.6;color:#d6d6d6">`)
    .replace(/<strong>/g, `<strong style="color:#ffffff">`)
    .replace(/<img (?![^>]*style=)([^>]*?)\/?>/g, `<img $1 width="504" style="display:block;width:100%;max-width:504px;height:auto;border:0;border-radius:4px;margin:6px 0 16px">`)
    .replace(/<a (?![^>]*class="btn")([^>]*)>/g, `<a $1 style="color:#ffffff;text-decoration:underline">`)
    .replace(/<h1>/g, `<h1 style="margin:0 0 14px;font-family:${C.font};font-size:30px;line-height:1.1;font-weight:900;text-transform:uppercase;color:${C.text}">`)
    .replace(/<p>/g, `<p style="margin:0 0 14px;font-family:${C.font};font-size:15px;line-height:1.6;color:#d6d6d6">`)
    .replace(/<a ([^>]*)class="btn"([^>]*)>/g, `<a $1$2 style="display:inline-block;margin:10px 0;padding:14px 26px;border:2px solid #ffffff;color:#ffffff;font-family:${C.font};font-size:14px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;text-decoration:none;border-radius:3px">`);
  return layout({ body, shopUrl, logoUrl, preheader,
    footer: `You're receiving this because you signed up at HS Sourced It. {{unsubscribe}}` });
}

/** Personal friends & family offer: one product at a set price, one-time link. */
function offerEmail({ name, productName, imageUrl, price, normalPrice, url, expiresAt, maxQty = 1, shopUrl, logoUrl }) {
  const hi = first(name) ? `Hi ${esc(first(name))},` : "Hi,";
  const exp = expiresAt ? new Date(expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
  const img = imageUrl
    ? `<img src="${esc(imageUrl)}" width="504" alt="${esc(productName)}" style="display:block;width:100%;max-width:504px;height:auto;border:0;border-radius:4px;margin:6px 0 18px">`
    : "";
  const was = normalPrice && Number(normalPrice) > Number(price)
    ? ` <span style="color:${C.muted};text-decoration:line-through;font-size:16px;font-weight:normal">${money(normalPrice)}</span>` : "";
  const body = `
    ${heading("Friends & family.")}
    ${p(`${hi} here's a private price, just for you.`)}
    ${img}
    <p style="margin:0 0 4px;font-family:${C.font};font-size:17px;font-weight:bold;color:${C.text}">${esc(productName)}</p>
    <p style="margin:0 0 14px;font-family:${C.font};font-size:26px;font-weight:900;color:${C.text}">${money(price)}${was}</p>
    ${button(url, "Get it at this price")}
    ${p(`This link is personal to you and works for <strong style="color:#fff">one order</strong>${maxQty > 1 ? ` (up to ${esc(maxQty)} items)` : " of one item"}.${exp ? ` It expires on <strong style="color:#fff">${esc(exp)}</strong>.` : ""} Please don't share it.`, `font-size:13px;color:${C.muted}`)}
    ${p("Any questions? Just reply to this email.", `font-size:13px;color:${C.muted}`)}`;
  return {
    subject: `Your friends & family price: ${productName}`,
    html: layout({ body, shopUrl, logoUrl, preheader: `${productName} for ${money(price)}, just for you.` }),
  };
}


/** Internal alert to the shop when an order is paid. */
function newOrderAlertEmail({ orderId, name, email, phone, address, items, total, friendsFamily, adminUrl, shopUrl, logoUrl }) {
  const toSource = (items || []).filter((i) => i.backorder);
  const body = `
    ${heading("New order 🔥")}
    ${p(`<strong style="color:#fff">${esc(orderId)}</strong> · ${money(total)}${friendsFamily ? ` · <strong style="color:#fff">Friends & family</strong>` : ""}`)}
    ${itemsTable(items, total)}
    ${toSource.length ? p(`<strong style="color:#fff">⚠ To source:</strong> ${toSource.map((i) => `${esc(i.qty)}× ${esc(i.name)} (${esc(i.size)})`).join(", ")}`) : ""}
    ${p(`<strong style="color:#fff">Customer</strong><br>${esc(name || "—")}<br>${esc(email || "")}${phone ? "<br>" + esc(phone) : ""}`)}
    ${address ? p(`<strong style="color:#fff">Deliver to</strong><br>${esc(address)}`) : ""}
    ${button(adminUrl, "Open orders in admin")}
    ${p("Replying to this email goes straight to the customer.", `font-size:12px;color:${C.muted}`)}`;
  return {
    subject: `🛒 New order ${orderId} — ${money(total)}${toSource.length ? " (items to source)" : ""}`,
    html: layout({ body, shopUrl, logoUrl, preheader: `${(items || []).length} item(s) · ${money(total)}` }),
  };
}

/** A personal message to a customer, written in admin. Plain text in, line breaks kept. */
function customerMessageEmail({ name, message, orderId, items, shopUrl, logoUrl }) {
  const paras = String(message || "").trim().split(/\n{2,}/).map((para) => p(esc(para).replace(/\n/g, "<br>"))).join("");
  const body = `
    ${paras}
    ${orderId ? `<p style="margin:22px 0 6px;font-family:${C.font};font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:${C.muted}">Order ${esc(orderId)}</p>${itemsTable(items)}` : ""}
    ${p("Just reply to this email if you have any questions.", `color:${C.muted};font-size:13px`)}`;
  return layout({ body, shopUrl, logoUrl, preheader: String(message || "").slice(0, 90) });
}

// ---------- shared: welcome codes ----------
// One-use welcome discount codes: each subscriber gets their own Stripe promotion code
// (e.g. WELCOME-7KQ2MX) that works once and expires after WELCOME_CODE_DAYS (default 30).
// The 5% coupon behind them ("Welcome 5% off") is created automatically in Stripe if it's missing.

const WELCOME_PERCENT = Number(Deno.env.get("WELCOME_PERCENT") ?? "5");
const WELCOME_CODE_DAYS = Number(Deno.env.get("WELCOME_CODE_DAYS") ?? "30");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L — easy to type

let stripe: Stripe | null = null;
const client = () => (stripe ??= new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2024-06-20" }));

// Finds the welcome coupon in Stripe (tagged hs_welcome in its metadata), or creates a new one.
// If someone deletes it in the Stripe dashboard, the next sign-up simply makes a fresh one.
let couponId: string | null = null;
async function ensureCoupon(): Promise<string> {
  if (couponId) {
    const c = await client().coupons.retrieve(couponId).catch(() => null);
    if (c && c.valid && !(c as { deleted?: boolean }).deleted) return couponId;
    couponId = null;
  }
  for await (const c of client().coupons.list({ limit: 100 })) {
    if (c.metadata?.hs_welcome === "true" && c.valid && c.percent_off === WELCOME_PERCENT) return (couponId = c.id);
  }
  const created = await client().coupons.create({
    percent_off: WELCOME_PERCENT, duration: "once", name: `Welcome ${WELCOME_PERCENT}% off`,
    metadata: { hs_welcome: "true" },
  });
  return (couponId = created.id);
}

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return "WELCOME-" + Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** Creates a one-use, expiring code for this email. Returns the code and its expiry date. */
async function createWelcomeCode(email: string): Promise<{ code: string; expiresAt: Date }> {
  const coupon = await ensureCoupon();
  const expiresAt = new Date(Date.now() + WELCOME_CODE_DAYS * 86400000);
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = randomCode();
    try {
      await client().promotionCodes.create({
        coupon, code, max_redemptions: 1,
        expires_at: Math.floor(expiresAt.getTime() / 1000),
        metadata: { email, kind: "welcome" },
      });
      return { code, expiresAt };
    } catch (e) {
      if (attempt === 3 || !/already exists|code/i.test((e as Error).message)) throw e;
    }
  }
  throw new Error("Couldn't create a welcome code");
}

// ---------- function ----------
// Newsletter signup from the shop: saves the customer, syncs to Brevo,
// and sends the welcome email with the discount code (first signup only).


Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { email: raw, name = "", website = "" } = await req.json();
    if (website) return json({ ok: true }); // honeypot field — bots fill it, humans can't see it
    const email = String(raw ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return json({ error: "Please enter a valid email" }, 400);
    const cleanName = String(name).slice(0, 80);

    const { data: existing } = await db.from("customers").select("marketing_opt_in, welcome_sent_at").eq("email", email).maybeSingle();
    const { error } = await db.rpc("subscribe", { p_email: email, p_name: cleanName });
    if (error) throw error;
    await syncBrevoContact(email, cleanName, true);

    // Only send the welcome email once per address. Claim it atomically first, so a double-tap
    // (two sign-ups arriving at the same moment) can't create two codes or send two emails.
    const { data: claimed } = existing?.welcome_sent_at ? { data: [] } : await db.from("customers")
      .update({ welcome_sent_at: new Date().toISOString() }).eq("email", email).is("welcome_sent_at", null).select("email");
    if (claimed && claimed.length) {
      // Their own one-use code. There's no shared fallback code: if Stripe can't make one right now,
      // the welcome email goes without it and asks them to reply for their code.
      let code = "", expiresAt: Date | null = null;
      try {
        ({ code, expiresAt } = await createWelcomeCode(email));
        await db.from("customers").update({ welcome_code: code, welcome_code_expires_at: expiresAt.toISOString(), welcome_code_failed_at: null }).eq("email", email);
      } catch (e) {
        console.error("welcome code failed — customer asked to reply for their code", e);
        await db.from("customers").update({ welcome_code_failed_at: new Date().toISOString() }).eq("email", email);
      }
      const { subject, html } = welcomeEmail({ name: cleanName, code, percent: PERCENT, expiresAt, shopUrl: SITE_URL, logoUrl: LOGO_URL });
      try {
        await sendMarketing(email, cleanName, subject, html, ["welcome"]);
      } catch (e) {
        console.error("welcome email failed", e);
        await db.from("customers").update({ welcome_sent_at: null }).eq("email", email); // allow a retry
      }
    }
    return json({ ok: true, already: !!existing?.marketing_opt_in });
  } catch (e) {
    console.error(e);
    return json({ error: "Couldn't sign you up right now — please try again." }, 500);
  }
});
