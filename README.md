# DigiMore Amazon Ads Backend

Backend-only Node.js/TypeScript/Express service for DigiMore's Amazon Ads profiles. This version preserves the existing profile discovery and read-only Sponsored Products campaign list, and adds PostgreSQL persistence plus asynchronous Sponsored Products reporting.

## Requirements

- Node.js 20+
- PostgreSQL 14+ (local is fine for development)
- Working Amazon Ads/LWA app credentials and access to the target profiles

## Install and configure

```bash
npm install
cp .env.example .env
```

Fill the Amazon Ads credentials and verified profile IDs in `.env`. Do not paste secrets into chat or commit `.env`.

Create a local database (if PostgreSQL is installed and running):

```bash
createdb digimore_ads
```

Set `DATABASE_URL` in `.env`, for example:

```env
DATABASE_URL=postgresql://localhost:5432/digimore_ads
```

If your local PostgreSQL requires a username/password, use a URL such as `postgresql://USERNAME:PASSWORD@localhost:5432/digimore_ads` (URL-encode special characters in credentials).

Apply the schema from the project root:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_reporting.sql
```

The schema creates `ad_reports` for Amazon report requests/status and `ad_report_rows` for imported report data stored as JSONB. The API does not automatically create or alter database tables at startup.

## Run and verify

```bash
npm run typecheck
npm test
npm run dev
```

In another terminal:

```bash
curl http://127.0.0.1:3000/health
curl http://127.0.0.1:3000/api/profiles
curl http://127.0.0.1:3000/api/profiles/configured-accounts
```

If `INTERNAL_API_KEY` is configured, send `-H 'x-internal-api-key: YOUR_LOCAL_KEY'` to `/api/*` requests. `/health` remains public. The server binds to `127.0.0.1` only.

## Existing read-only endpoints

- `GET /health`
- `GET /api/profiles`
- `GET /api/profiles/configured-accounts`
- `GET /api/profiles/digimore/sp/campaigns?maxResults=10`
- `GET /api/profiles/digimore-llp/sp/campaigns?state=ENABLED&maxResults=10`

## Reporting API

Reports are asynchronous: request one, poll its status, then import the completed report. The reporting endpoints require PostgreSQL and a configured profile.

### 1. Request a report

```bash
curl -X POST http://127.0.0.1:3000/api/reports/digimore \
  -H 'content-type: application/json' \
  -H 'x-internal-api-key: YOUR_LOCAL_KEY' \
  -d '{"reportType":"spCampaigns","startDate":"2026-10-01","endDate":"2026-10-07","timeUnit":"DAILY"}'
```

Supported report type IDs in this implementation: `spCampaigns`, `spAdvertisedProduct`, `spSearchTerm`, `spTargeting`, `spPurchasedProduct`. The report configuration uses predefined column/group selections in `src/modules/reports/reports.routes.ts`. Amazon may reject a configuration if columns or groupings are not supported for the specific report version/profile; if so, use the returned Amazon error to adjust that template. Date format is `YYYY-MM-DD`; time unit is `DAILY` or `SUMMARY`.

The response returns a local database report `id` and Amazon `reportId`. Use the local database `id` in the following endpoints.

### 2. Check status

```bash
curl -H 'x-internal-api-key: YOUR_LOCAL_KEY' \
  http://127.0.0.1:3000/api/reports/digimore/1
```

This calls Amazon's V3 reporting status endpoint and returns its current status. Repeat while the status is pending/in progress.

### 3. Import when completed

```bash
curl -X POST -H 'x-internal-api-key: YOUR_LOCAL_KEY' \
  http://127.0.0.1:3000/api/reports/digimore/1/import
```

The import endpoint checks status again, downloads the report from Amazon's pre-signed URL without attaching Ads API credentials, decompresses GZIP when present, and stores each JSON row in PostgreSQL. If Amazon has not completed the report yet, it returns HTTP 409 and the current status. Re-run the status/import request later.

### 4. Read imported rows and report history

```bash
curl -H 'x-internal-api-key: YOUR_LOCAL_KEY' \
  'http://127.0.0.1:3000/api/reports/digimore/1/rows?limit=100&offset=0'
curl -H 'x-internal-api-key: YOUR_LOCAL_KEY' \
  http://127.0.0.1:3000/api/reports/digimore
```

Rows are returned as JSONB with pagination (`limit` up to 500). Re-importing a report replaces that report's stored rows rather than duplicating them.

## Important notes

- No campaign create/update/delete operations were added; the existing campaign endpoint remains read-only.
- Reporting configuration templates should be verified against the currently enabled Amazon Ads API/report specification. The supplied Postman collection contains examples, but its examples may be dated.
- This version does not yet include a scheduled worker, retry queue, automatic polling, or automatic daily sync. Status checks and imports are initiated via API calls.
- Protect the local API key and database credentials. Before deploying to AWS, move secrets to AWS Secrets Manager, configure network/security controls, and add operational monitoring.
