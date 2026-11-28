// Admin-only: money-off vouchers (Admin › Vouchers).
//   { action: "create", amount, count, expires_on: "YYYY-MM-DD", min_spend?, note? }
//       → makes `count` one-use Stripe promotion codes like HS10-7KQ2MX for £amount off
//   { action: "email", code, email, name?, message? }  → emails a voucher to someone
//   { action: "cancel", code }                          → switches the code off in Stripe
// The Stripe webhook marks a voucher used (and which order) when someone pays with it.
import Stripe from "npm:stripe@16";
import { db, json, cors, requireAdmin, sendEmail, SITE_URL, LOGO_URL, logEvent } from "../_shared/email.ts";
import { voucherEmail } from "../_shared/templates.js";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2024-06-20" });
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L — easy to type
const randomPart = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join("");

// One Stripe coupon per amount ("£10 voucher"), found by its metadata or created
async function couponFor(pence: number): Promise<string> {
  for await (const c of stripe.coupons.list({ limit: 100 })) {
    if (c.metadata?.hs_voucher === "true" && c.amount_off === pence && c.currency === "gbp" && c.valid) return c.id;
  }
  const label = "£" + (pence % 100 ? (pence / 100).toFixed(2) : pence / 100);
  const c = await stripe.coupons.create({ amount_off: pence, currency: "gbp", duration: "once", name: `${label} voucher`, metadata: { hs_voucher: "true" } });
  return c.id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = await requireAdmin(req);
  if (!admin) return json({ error: "Not an admin" }, 403);
  const b = await req.json().catch(() => ({}));
  try {
    if (b.action === "create") {
      const amount = Math.round(Number(b.amount) * 100) / 100;
      const count = Math.floor(Number(b.count) || 1);
      const minSpend = Math.max(0, Math.round(Number(b.min_spend || 0) * 100) / 100);
      if (!(amount > 0 && amount <= 1000)) return json({ error: "Enter an amount between £0.01 and £1000" }, 400);
      if (count < 1 || count > 50) return json({ error: "You can make 1–50 vouchers at a time" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expires_on || "")) return json({ error: "Pick an expiry date" }, 400);
      const expires = new Date(b.expires_on + "T23:59:59Z"); // end of that day
      if (expires.getTime() < Date.now() + 3600000) return json({ error: "The expiry date needs to be in the future" }, 400);

      const coupon = await couponFor(Math.round(amount * 100));
      const prefix = "HS" + (amount % 1 ? Math.floor(amount) : amount) + "-";
      const made: any[] = [];
      for (let i = 0; i < count; i++) {
        for (let attempt = 0; ; attempt++) {
          const code = prefix + randomPart();
          try {
            const pc = await stripe.promotionCodes.create({
              coupon, code, max_redemptions: 1, expires_at: Math.floor(expires.getTime() / 1000),
              ...(minSpend > 0 ? { restrictions: { minimum_amount: Math.round(minSpend * 100), minimum_amount_currency: "gbp" } } : {}),
              metadata: { kind: "voucher", note: String(b.note || "").slice(0, 400) },
            });
            made.push({ code, amount, min_spend: minSpend, expires_at: expires.toISOString(), note: String(b.note || "").slice(0, 200), stripe_promo_id: pc.id });
            break;
          } catch (e) {
            if (attempt >= 3 || !/already exists|code/i.test((e as Error).message)) throw e;
          }
        }
      }
      const { data, error } = await db.from("vouchers").insert(made).select();
      if (error) throw new Error("Saving vouchers failed: " + error.message);
      await logEvent("vouchers", made[0].code, "Vouchers", `Made ${count} × £${amount.toFixed(2)} voucher${count > 1 ? "s" : ""} (${made.map((m) => m.code).join(", ")})`, {}, admin);
      return json({ ok: true, vouchers: data });
    }

    const { data: v } = await db.from("vouchers").select("*").eq("code", String(b.code || "")).maybeSingle();
    if (!v) return json({ error: "Voucher not found" }, 404);

    if (b.action === "cancel") {
      if (v.used_at) return json({ error: "That voucher has already been used" }, 400);
      if (v.stripe_promo_id) await stripe.promotionCodes.update(v.stripe_promo_id, { active: false });
      const { data } = await db.from("vouchers").update({ cancelled_at: new Date().toISOString() }).eq("code", v.code).select().single();
      await logEvent("vouchers", v.code, v.code, `Voucher ${v.code} cancelled`, {}, admin);
      return json({ ok: true, voucher: data });
    }

    if (b.action === "email") {
      const to = String(b.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ error: "Enter a valid email address" }, 400);
      if (v.used_at || v.cancelled_at || new Date(v.expires_at) < new Date()) return json({ error: "That voucher can't be used any more" }, 400);
      const { subject, html } = voucherEmail({ name: b.name || "", code: v.code, amount: v.amount, minSpend: v.min_spend, expiresAt: v.expires_at,
        message: String(b.message || "").slice(0, 1000), shopUrl: SITE_URL, logoUrl: LOGO_URL });
      await sendEmail({ to, name: b.name || "", subject, html, kind: "transactional", tags: ["voucher"] });
      const { data } = await db.from("vouchers").update({ sent_to: to, sent_at: new Date().toISOString() }).eq("code", v.code).select().single();
      await logEvent("vouchers", v.code, v.code, `Voucher ${v.code} emailed to ${to}`, {}, admin);
      return json({ ok: true, voucher: data });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Stripe/voucher error: " + (e as Error).message }, 500);
  }
});
