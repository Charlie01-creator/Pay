# SOLE setup (test mode first)
1. Supabase: new project, SQL Editor, run supabase/schema.sql.
2. Vercel: upload this folder, add these environment variables, redeploy:
   SUPABASE_URL, SUPABASE_SECRET_KEY (secret or service_role key),
   FLW_SECRET_KEY, FLW_PUBLIC_KEY (v3 TEST keys), FLW_SECRET_HASH (a long random string you make up).
3. Flutterwave > Settings > Webhooks: URL https://YOUR-SITE/api/pay, same secret hash.
4. Test: successful card, declined card, closed window. Check orders and stock in Supabase Table Editor.
5. Live: real stock and prices, live keys, ALLOW_LIVE=true.

Orders: update `status` in the Table Editor (processing, dispatched, delivered). `paid_no_stock` needs a refund or swap.
`pending` means not confirmed as paid: do not ship.
