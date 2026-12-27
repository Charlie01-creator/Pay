const { randomBytes, timingSafeEqual } = require("node:crypto");
const env = process.env;

async function json(url, headers, body) {
  const r = await fetch(url, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const db = (path, body) => json(`${env.SUPABASE_URL}/rest/v1/${path}`, { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` }, body);

// Always asks Flutterwave itself before an order counts as paid.
async function settle(id, ref) {
  if (!/^\d+$/.test(String(id)) || !/^sole-[a-f0-9]{32}$/.test(String(ref))) return { paid: false };
  const [order] = await db(`orders?ref=eq.${ref}&select=amount,status`);
  if (!order) return { paid: false };
  const { data } = await json(`https://api.flutterwave.com/v3/transactions/${id}/verify`, { Authorization: `Bearer ${env.FLW_SECRET_KEY}` });
  if (data?.status !== "successful" || data.tx_ref !== ref || data.currency !== "UGX" || !(Number(data.amount) >= order.amount)) return { paid: false };
  const status = await db("rpc/mark_paid", { p_ref: ref, p_flw: Number(id) });
  return { paid: true, amount: order.amount, status };
}

module.exports = async function handler(req, res) {
  const key = env.FLW_SECRET_KEY || "", pub = env.FLW_PUBLIC_KEY || "";
  const test = key.startsWith("FLWSECK_TEST");
  if (!key || !env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return res.status(503).json({ error: "The shop is not set up yet." });
  try {
    const hash = req.headers["verif-hash"];
    if (hash !== undefined) { // Flutterwave webhook
      const a = Buffer.from(String(hash)), b = Buffer.from(env.FLW_SECRET_HASH || "");
      if (!b.length || a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).end();
      if (req.body?.event === "charge.completed") await settle(req.body.data?.id, req.body.data?.tx_ref);
      return res.status(200).end();
    }
    if (req.method === "GET" && req.query.tx_ref) return res.json(await settle(req.query.id, req.query.tx_ref));
    if (req.method === "GET") return res.json({ shoes: await db("shoes?select=id,price"), stock: await db("stock?select=shoe,size,qty") });

    if (!test && env.ALLOW_LIVE !== "true") return res.status(503).json({ error: "Live payments are switched off." });
    if (!pub.startsWith(test ? "FLWPUBK_TEST" : "FLWPUBK-")) return res.status(503).json({ error: "Check the public key." });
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
    res.json({ public_key: pub, tx_ref: ref, amount, customer: { email: b.email, name: b.name, phone_number: b.phone } });
  } catch (e) {
    console.error("pay", e.message);
    res.status(502).json({ paid: false, error: "Something went wrong. Please try again." });
  }
};
