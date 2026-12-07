# Family Budget Tracker — free public-link version

A simple one-page family budget tracker for James, Mom, Mau, and Maku.

- Mom adds money to the budget.
- Mau/Maku post spending with proof of what they bought or used money for.
- Spending deducts from the remaining budget.
- Mom can view proof, reply, mark entries reviewed, or void wrong entries.
- Budget Tips are rule-based from totals and simple rules — no AI analyzer, no OCR.

## Architecture

- **Frontend:** static HTML/CSS/JavaScript hosted free on GitHub Pages.
- **Backend:** free Supabase Postgres accessed through PostgREST RPC functions.
- **Money:** stored as centavos (`amount_centavos`) to avoid floating-point errors.
- **Proof images:** compressed in the browser to JPEG data URLs and stored in Postgres for this small family MVP.
- **Security:** direct table access is denied to `anon`/`authenticated`; the browser can only execute RPC functions. PINs are bcrypt-hashed. Session tokens are random and stored hashed in the database.

Supabase project already prepared:

- Project ref: `qslegouuomfvifbshfwo`
- URL: `https://qslegouuomfvifbshfwo.supabase.co`
- `config.js` already contains the public publishable/anon key.

Never commit a Supabase `service_role`/secret key or database password. None is needed by this app.

## Deploy steps

### 1. Run the SQL

1. Open Supabase Dashboard → project `qslegouuomfvifbshfwo`.
2. Go to **SQL Editor**.
3. Open `supabase/schema.sql` from this folder.
4. Paste the whole file into the SQL Editor and click **Run**.
5. Confirm there are no errors. The script creates tables, indexes, RLS settings, profiles for Mom/Mau/Maku/James, and RPC functions.

### 2. Confirm `config.js`

`config.js` should look like this:

```js
window.FBT_CONFIG = {
  SUPABASE_URL: "https://qslegouuomfvifbshfwo.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_GWXfIt0y5XeChnN5-WaZ5w_bUk6hx6x"
};
```

The publishable/anon key is safe for frontend use. Do not replace it with a secret/service-role key.

### 3. Publish on GitHub Pages

Create a public GitHub repository, for example `family-budget-tracker`, then upload these files to the repository root:

```text
index.html
styles.css
app.js
config.js
supabase/schema.sql
README.md
```

Then in GitHub:

1. Open the repository → **Settings** → **Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Branch: `main`, folder: `/ (root)`.
4. Save.
5. Wait for GitHub Pages to finish, then open the Pages URL, usually:
   `https://lukatdamoves.github.io/family-budget-tracker/`

### 4. First setup — James does this before sharing

1. Open the GitHub Pages link.
2. The app should show **First setup**.
3. James sets 4–8 digit PINs for Mom, Mau, Maku, and James.
4. After setup, the starting budget of **₱2,139.72** is seeded.
5. Share the link and each person’s PIN privately. Do not post PINs in the repository or group chats.

Important: whoever opens the link before setup could set the PINs, so James should complete setup immediately after deployment and before sending the link to anyone.

## Test checklist

After setup:

1. Log in as **Mom**.
2. Tap **Load example data**.
3. Confirm the remaining budget, summaries, filters, and Budget Tips update.
4. Open Mau’s groceries example. Confirm it says **Not reviewed yet**.
5. Use a quick reply like “Please cut spending on this,” edit the text if needed, then tap **Reply + mark reviewed**.
6. Confirm the entry shows **Reviewed by Mom**.
7. Log in as **Mau**. Confirm the new-reply badge appears, open the entry, and reply back.
8. Log in as **Maku**. Add a real test spending entry with an item photo or screenshot. Confirm it deducts and appears as **Not reviewed yet**.
9. Log in as **Mom**. Void the test entry and confirm the amount returns to the budget.
10. Tap **Clear example data** and confirm only example entries disappear.
11. Change one PIN and confirm the old PIN no longer works.

## Daily use

- **Mom:** Add money when sending budget. Review new entries, reply if spending should be cut, void wrong entries.
- **Mau/Maku:** Every spend needs amount, date, category, explanation, and proof photo. Proof can be a receipt, item photo, payment screenshot, ticket/fare, or other proof.
- **James:** Admin. Can add money/spending, review, void, load/clear examples, and reset PINs.

## Free-tier notes

- GitHub Pages is free for public repositories.
- Supabase free projects can pause after inactivity. If the app suddenly cannot connect after days of no use, open the Supabase dashboard and resume/restore the project if prompted.
- Proof images are compressed in the browser. Very large or HEIC photos may fail on some phones; use JPG/PNG or a screenshot if needed.
- This MVP stores proof images as data URLs in Postgres. That is simple and free for a small family, but if usage grows, move proofs to Supabase Storage with private signed URLs.

## Troubleshooting

- **“Supabase is not configured yet”** — `config.js` still has placeholders or the URL/key was edited incorrectly.
- **“setup already done”** — PINs were already set. Log in instead. James can reset PINs after logging in.
- **“invalid session”** — log in again. Sessions last 30 days.
- **Proof upload fails** — retake the photo closer, use JPG/PNG, or upload a screenshot. The app compresses to about 350KB when possible.
- **GitHub Pages shows old version** — wait a minute, hard-refresh, or check the repository Pages deployment status.
- **RPC/function not found** — re-run `supabase/schema.sql` in the Supabase SQL Editor and confirm it finished without errors.
