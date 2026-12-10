# Hosting on the Vercel free plan

| Part | Runs on |
|---|---|
| Website (`web/`) and API (`api/index.ts`) | Vercel, Singapore |
| Database | Neon free Postgres, Singapore |
| Amazon Ads sync (`npm run sync:due`) | GitHub Actions, hourly |

## Know these limits first

- **Terms:** Vercel's free (Hobby) plan is for non-commercial, personal use. A company dashboard falls outside that, so Vercel may pause it. Pro removes the problem; no code changes are needed to switch.
- **Database space:** Neon free holds 0.5 GB. The local database was 242 MB on 10 Dec 2026 and grows by roughly 2.5 MB a day, so expect it to fill in about 3–4 months. Plan to delete old search-term and target rows, or pay for storage.
- **Freshness:** data syncs hourly, and GitHub sometimes starts scheduled runs late.
- **Uploads:** 4 MB per file.
- **GitHub minutes:** private repositories get 2,000 free a month. Hourly runs should use roughly 1,500; check after the first week.

## 1. Push the code

Check that the repository is **private**, then commit and push. `.gitignore` already keeps `.env`, the sales CSV and the developer brief out.

## 2. Create the database

In Neon, create a project with **Postgres 18** in **Singapore**. Copy both connection strings:

- **Pooled** (host contains `-pooler`): for Vercel.
- **Direct** (no `-pooler`): for GitHub and your laptop. The sync's job locks need it.

## 3. Copy your data

Stop the local worker first. In PowerShell:

```powershell
$pg = "C:\Program Files\PostgreSQL\18\bin"
& "$pg\pg_dump.exe" -Fc --no-owner --no-privileges --exclude-table-data=sessions -h localhost -U <local-user> -f "$HOME\digimore.dump" digimore_ads
& "$pg\pg_restore.exe" --no-owner --no-privileges -d "<direct-url>" "$HOME\digimore.dump"
Remove-Item "$HOME\digimore.dump"   # it contains your cost data
```

## 4. Set new passwords

The copy brings your local logins with it. Give both accounts new passwords before the site is public:

```powershell
$env:DATABASE_URL = "<direct-url>"
npm run user -- reset-password --email <director-email>
npm run user -- reset-password --email <ads-manager-email>
Remove-Item Env:DATABASE_URL
```

## 5. Create the Vercel project

Import the GitHub repository, leaving the root directory as the repository root. `vercel.json` supplies the build settings. Add these environment variables:

| Name | Value |
|---|---|
| `DATABASE_URL` | Neon **pooled** string |
| `DB_POOL_MAX` | `3` |
| `AMAZON_ADS_PROFILE_DIGIMORE` | same as your `.env` |

- Do **not** set `NODE_ENV`: it would stop the build tools installing.
- Do **not** set `INTERNAL_API_KEY`: without it the old service routes under `/api` stay switched off.
- The website never calls Amazon, so Vercel needs no Amazon secrets.

On the free plan, create the project from the account that owns the repository. Otherwise Vercel may block deployments from a private repository.

## 6. Turn on the sync

In GitHub, under **Settings → Secrets and variables → Actions**, add:

`DATABASE_URL_DIRECT`, `AMAZON_ADS_CLIENT_ID`, `AMAZON_ADS_CLIENT_SECRET`, `AMAZON_ADS_REFRESH_TOKEN`, `AMAZON_ADS_PROFILE_DIGIMORE`

Then open **Actions → sync → Run workflow** and check that it passes. Once it passes, switch on the hourly schedule: on the same settings page, under **Variables**, add `SYNC_ENABLED` with the value `true`. Leave the local worker off from now on.

## 7. Check the live site

- Sign in as the director and as the ads manager.
- Confirm the dashboard shows figures and the P&L page loads for the director only.
- Upload one billing statement PDF (this exercises the PDF library on Vercel).
- Open the browser console and look for blocked-content (CSP) errors.

## Later schema changes

Run `npm run migrate` from your laptop with `$env:DATABASE_URL` set to the direct string, then push the code.
