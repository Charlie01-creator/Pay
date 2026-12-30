const { randomBytes, timingSafeEqual } = require("node:crypto");
const env = process.env;
const NAMES = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "PESAPAL_CONSUMER_KEY", "PESAPAL_CONSUMER_SECRET"];
// Removes stray spaces, quotes and URL endings picked up while pasting.
for (const n of NAMES) if (env[n]) env[n] = env[n].trim().replace(/^["']|["']$/g, "");
if (env.SUPABASE_URL) env.SUPABASE_URL = env.SUPABASE_URL.replace(/(\/rest\/v1)?\/*$/, "");

async function json(url, headers, body) {
  const r = await fetch(url, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const db = (path, body) => json(`${env.SUPABASE_URL}/rest/v1/${path}`, { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` }, body)
  .catch((e) => { throw new Error(`Supabase: ${e.message} ${e.cause?.code || ""}`); });

const BASE = env.PESAPAL_ENV === "live" ? "https://pay.pesapal.com/v3" : "https://cybqa.pesapal.com/pesapalv3";
let ipnId;

async function pesapal(path, body, token) {
  const d = await json(`${BASE}/api/${path}`, { Accept: "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body)
    .catch((e) => { throw new Error(`Pesapal ${path}: ${e.message} ${e.cause?.code || ""}`); });
  if (d?.error?.code || d?.error?.message) throw new Error(`Pesapal: ${d.error.code} ${d.error.message}`);
  return d;
}
const login = async () => {
  const { token } = await pesapal("Auth/RequestToken", { consumer_key: env.PESAPAL_CONSUMER_KEY, consumer_secret: env.PESAPAL_CONSUMER_SECRET });
  if (!token) throw new Error("Pesapal rejected the keys");
  return token;
};

// Only Pesapal's own status answer can mark an order as paid.
async function settle(tracking, ref) {
  if (!/^[\w-]{10,60}$/.test(String(tracking)) || !/^sole-[a-f0-9]{32}$/.test(String(ref))) return { paid: false };
  const [order] = await db(`orders?ref=eq.${ref}&select=amount`);
  if (!order) return { paid: false };
  const s = await json(`${BASE}/api/Transactions/GetTransactionStatus?orderTrackingId=${tracking}`, { Accept: "application/json", Authorization: `Bearer ${await login()}` });
  if (s.status_code !== 1 || s.merchant_reference !== ref || s.currency !== "UGX" || !(Number(s.amount) >= order.amount))
    return { paid: false, state: s.payment_status_description };
  const status = await db("rpc/mark_paid", { p_ref: ref, p_flw: null });
  return { paid: true, amount: order.amount, status };
}

module.exports = async function handler(req, res) {
  const missing = NAMES.filter((n) => !env[n]);
  if (missing.length) return res.status(503).json({ error: "Missing in Vercel: " + missing.join(", ") });
  try {
    const q = req.query || {};
    if (q.OrderNotificationType) { // Pesapal's notification (IPN)
      await settle(q.OrderTrackingId, q.OrderMerchantReference);
      return res.json({ orderNotificationType: q.OrderNotificationType, orderTrackingId: q.OrderTrackingId, orderMerchantReference: q.OrderMerchantReference, status: 200 });
    }
    if (q.OrderTrackingId) return res.json(await settle(q.OrderTrackingId, q.OrderMerchantReference));
    if (req.method === "GET") return res.json({ shoes: await db("shoes?select=id,price"), stock: await db("stock?select=shoe,size,qty") });

    const b = req.body || {};
    if (!["name", "email", "phone", "address"].every((f) => typeof b[f] === "string" && b[f].trim() && b[f].length <= 200)) return res.status(400).json({ error: "Check your details." });
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 10) return res.status(400).json({ error: "Your cart is empty." });
    const [shoes, stock] = await Promise.all([db("shoes?select=id,price"), db("stock?select=shoe,size,qty")]);
    let amount = 0;
    const seen = new Set(), items = [];
    for (const i of b.items) {
      const shoe = shoes.find((s) => s.id === i?.shoe), have = stock.find((s) => s.shoe === i?.shoe && s.size === i?.size);
      const k = `${i?.shoe}-${i?.size}`;
      if (!shoe || !have || seen.has(k) || !Number.isInteger(i.qty) || i.qty < 1 || i.qty > have.qty) return res.status(400).json({ error: "A pair in your cart has sold out. Remove it and try again." });
      seen.add(k);
      amount += shoe.price * i.qty;
      items.push({ shoe: i.shoe, size: i.size, qty: i.qty });
    }
    const ref = `sole-${randomBytes(16).toString("hex")}`;
    await db("orders", { ref, items, amount, name: b.name, email: b.email, phone: b.phone, address: b.address });
    const site = (env.APP_URL || `https://${req.headers.host}`).replace(/\/$/, "");
    const token = await login();
    ipnId ||= (await pesapal("URLSetup/RegisterIPN", { url: `${site}/api/pay`, ipn_notification_type: "GET" }, token)).ipn_id;
    const [first_name, ...rest] = b.name.trim().split(/\s+/);
    const order = await pesapal("Transactions/SubmitOrderRequest", {
      id: ref, currency: "UGX", amount, description: "SOLE shoe order",
      callback_url: `${site}/`, notification_id: ipnId,
      billing_address: { email_address: b.email, phone_number: b.phone, first_name, last_name: rest.join(" "), country_code: "UG", line_1: b.address },
    }, token);
    if (!order.redirect_url) throw new Error("No payment page returned");
    res.json({ link: order.redirect_url });
  } catch (e) {
    console.error("pay", e.message);
    // Details are shown only in the sandbox, never to live customers.
    res.status(502).json({ paid: false, error: env.PESAPAL_ENV === "live" ? "Something went wrong. Please try again." : "Debug: " + e.message });
  }
};
