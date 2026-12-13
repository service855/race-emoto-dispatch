# Race E-Moto Dispatch

Warehouse board for [Race E-Moto](https://www.race-emoto.com.au). Packers pick and photograph orders on a phone. A dispatch manager reviews them, prints 4×6 labels and packing slips, builds a carrier manifest, and can mark the order fulfilled in Shopify.

The board uses the Race E-Moto site theme, is phone-first, and is blocked from search engines. It keeps working through a short Wi-Fi drop: the service worker caches the shell and the offline page reloads every 5 seconds.

## Demo sign-in

| | |
| --- | --- |
| Your name | Any name, up to 60 characters |
| Team password | `racepack` |
| Manager PIN | `2468` |

Type a name, then the team password. Pick n Pack is the warehouse role. Dispatch Manager also needs the PIN. The browser remembers the last name on that device. Change the password, PIN, and `SESSION_SECRET` before anyone outside the warehouse can open the app.

## Run it

Node.js 22 or newer. No extra packages.

```bash
cp .env.example .env
npm start
```

Open http://localhost:8787

```bash
npm test
```

Leave `SHOPIFY_ADMIN_TOKEN`, `SHOPIFY_CLIENT_ID`, and `SHOPIFY_CLIENT_SECRET` empty to use the built-in demo orders. Those orders use real Race E-Moto catalogue SKUs: Sirris forks and shocks, Race Spec foot pegs, EBMX controllers, and related parts. Customer labels are a first name and initial.

## Pick n Pack

1. Sign in with your name, the team password, and **Pick n pack**.
2. Open an order. Tick each line. Ticks are stored in the local SQLite database and survive a reload.
3. Photograph the packed parcel. The phone input uses `accept="image/*"` and `capture="environment"`. JPEG, PNG, and WebP are accepted.
4. Type a tracking number, or use **Scan label** when the browser has a barcode detector. If the camera is missing, type the number.
5. **Generate / queue label**. That opens a 4×6 label and packing slip, and puts the order on the manager print queue.

If the phone drops off Wi-Fi, the shell stays on screen. Ticks made offline are kept on the phone and sent again every 5 seconds once `/health` answers.

## Dispatch manager

Sign in with the manager PIN, or unlock it from the phone header. Manager routes answer **403** until the PIN has been checked. The PIN stays in the server session. It is never sent back to the browser.

- **Overview.** Orders sit in Unfulfilled, Picking, Packed, Label Ready, Dispatched, or Needs Attention.
- **Review.** Check the parcel photo, tracking, carrier, weight, and size. Flag an order when something needs a retake.
- **Print queue.** The default is a 4×6 inch thermal label (`@page { size: 4in 6in; margin: 0; }`). A4 is the secondary print option.
- **MyPost Business CSV.** Download a domestic bulk-upload file for the selected orders, or for every label-ready MyPost order from the overview. Service types are Parcel Post (`PP`) and Express Post (`EXP`).
- **Manifests.** Selected orders are grouped by carrier. Print the handover sheet, then mark the batch lodged.
- **Mark fulfilled in Shopify.** Shows the exact fulfillment payload. With the safety switch off, nothing is written.

Australia Post MyPost Business is the default carrier. `src/carriers.js` has the adapter. Leave `MYPOST_API_KEY` and `MYPOST_ACCOUNT_NUMBER` empty until the account exists. Until then, upload the CSV in MyPost Business. Sendle and Starshipit adapters remain available.

## Shopify

```bash
SHOPIFY_SHOP=khaxtt-hz.myshopify.com
SHOPIFY_ADMIN_TOKEN=shpca_...
SHOPIFY_CLIENT_ID=
SHOPIFY_CLIENT_SECRET=
ENABLE_SHOPIFY_FULFILLMENT=false
```

Connect with a static Admin API token or with a Dev Dashboard client credentials app. When `SHOPIFY_ADMIN_TOKEN` is set, that token is used and the client id and secret are ignored. When the token is blank and `SHOPIFY_SHOP`, `SHOPIFY_CLIENT_ID`, and `SHOPIFY_CLIENT_SECRET` are all set, the board requests an Admin API access token (`grant_type=client_credentials`) and keeps it in memory. The cached token is refreshed when it is within 5 minutes of expiry. A `401` from Shopify drops that cached token, fetches another, and retries the request once. A static admin token is not retried.

Leave the token, client id, and client secret empty to use the built-in demo orders. The token or the Dev Dashboard app needs permission to read orders and to write fulfillments. On startup the board pulls unfulfilled orders. The screens show the order name and a customer name. Recipient delivery fields are kept only for the MyPost Business CSV and are not printed on labels. The client secret and access token are never written to logs.

`ENABLE_SHOPIFY_FULFILLMENT` defaults to `false`. **Mark fulfilled in Shopify** then returns the payload and does not call Shopify. Set it to `true` only when a live write is intended. A second fulfill for the same order returns the original result and does not create another Shopify fulfillment.

Demo orders are for the preview. Do not turn the safety switch on against the demo set and expect Shopify to accept those ids.

## Labels and the return address

Labels say **Race E-Moto** as the sender and default to 4×6 thermal. `RETURN_ADDRESS` is blank, so labels and the MyPost CSV do not include a sender street, suburb, or postcode. Set `RETURN_ADDRESS` only if that first sender line should be filled in. Do not put a warehouse street into the app itself.

## Holds, serials, and unpaid orders

Put an order or a line on Checked, Paused, Backordered, or Held with a reason and an optional hold-until date. The note shows on the pick queue and the dispatch board, with who last touched it. Unpaid and payment-pending orders stay held and cannot be packed, labelled, or fulfilled until a dispatch manager releases them.

Serial numbers and VINs are saved on the line. The fulfillment preview writes them into the Shopify order note and as `serial:` tags. Holds sync the same way: a dry-run payload until `ENABLE_SHOPIFY_FULFILLMENT=true` on a live Shopify order.

Express orders wear a blue Express badge and sit at the top of both queues. Returns is in the header. Set `SHOPIFY_RETURNS_URL` to jump straight to Shopify, or use the in-app returns log.

Add the board to a phone home screen from `/manifest.json`. It opens full screen as REM Dispatch.

## Production

The app is v1.1. The legal entity is **New System Developments Pty Ltd** trading as **Race E-Moto**, ABN **86 167 195 119**. Public contact is [www.race-emoto.com.au](https://www.race-emoto.com.au), `bdm@race-emoto.com.au`, and `0490 805 069`. `RETURN_ADDRESS` stays blank, so labels and the MyPost CSV do not include a sender street, suburb, state, or postcode.

`Dockerfile` and `render.yaml` run the board with a persistent disk at `/var/data` for the SQLite file and parcel or serial photos. `GET /healthz` returns `{ "ok": true }` for the platform health check. `GET /health` stays in place for the warehouse phone reconnect loop.

On Render, `TRUST_PROXY=true`. The session cookie is `Secure` when `COOKIE_SECURE=true` or when the proxy sends `X-Forwarded-Proto: https`.

Settings includes a read-only **Go-live checklist**. The same status is `GET /api/go-live` for a signed-in dispatch manager. It reports the Shopify shop (`khaxtt-hz.myshopify.com`), whether Shopify is connected, which auth mode is active (`static`, `client_credentials`, or `none`), fulfillment dry-run versus live, and MyPost Business CSV versus API mode.

Shopify custom app scopes:

- `read_orders`
- `write_orders`
- `write_assigned_fulfillment_orders`
- `write_merchant_managed_fulfillment_orders`
- `read_products`

| Variable | Purpose |
| --- | --- |
| `TEAM_PASSWORD` | Shared warehouse password |
| `MANAGER_PIN` | Dispatch manager PIN |
| `SESSION_SECRET` | Signs the session cookie |
| `SHOPIFY_SHOP` | `khaxtt-hz.myshopify.com` |
| `SHOPIFY_ADMIN_TOKEN` | Static Admin API token. When set, it wins over client credentials. Blank, with no client credentials, runs the demo catalogue |
| `SHOPIFY_CLIENT_ID` | Dev Dashboard app client id. Used only when `SHOPIFY_ADMIN_TOKEN` is blank |
| `SHOPIFY_CLIENT_SECRET` | Dev Dashboard app client secret. Paired with `SHOPIFY_CLIENT_ID` to fetch an Admin API token. Never log it |
| `ENABLE_SHOPIFY_FULFILLMENT` | `false` is dry-run. `true` writes fulfillments and hold or serial notes |
| `MYPOST_API_KEY` | Blank keeps MyPost in CSV mode |
| `MYPOST_ACCOUNT_NUMBER` | MyPost Business account, when it exists |
| `MYPOST_DEFAULT_SERVICE` | `PP` Parcel Post or `EXP` Express Post |
| `RETURN_ADDRESS` | Leave blank |
| `SENDER_NAME` | `Race E-Moto` |
| `SENDER_BUSINESS_NAME` | `New System Developments Pty Ltd` |
| `SENDER_EMAIL` | `bdm@race-emoto.com.au` |
| `SENDER_PHONE` | `0490805069` |
| `DATABASE_PATH` | SQLite file. Production uses `/var/data/dispatch.sqlite` |
| `DATA_DIR` | Photos. Production uses `/var/data` |
| `TRUST_PROXY` | Honour `X-Forwarded-Proto` behind HTTPS |
| `COOKIE_SECURE` | Force the Secure cookie flag |
| `SHOPIFY_RETURNS_URL` | Optional Returns shortcut |

The MyPost CSV uses Australia Post domestic bulk-import columns, including recipient name, business name, address lines, suburb, state, postcode, email, phone, weight, dimensions, delivery instructions, the order number, and `PP` or `EXP`. Cells with commas or quotes are escaped. The export warns when an order has no postcode or no weight. Sender address cells stay empty while `RETURN_ADDRESS` is blank.

## Search engines

Every response sends `X-Robots-Tag: noindex, nofollow`. HTML pages include the same robots meta tag. `/robots.txt` disallows all crawlers.

## Where data lives

SQLite and parcel photos are under `data/` (override with `DATABASE_PATH` and `DATA_DIR`). The file is created on first start. It holds pick progress, the name recorded on each action, photos, the print queue, manifests, and carrier or label settings.
