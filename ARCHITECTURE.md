# Architecture

Serverless backend on Vercel (Node.js 20, ES modules). Each file in `api/` is one
function. Shared logic lives in the `_`-prefixed modules. State is in Supabase / Postgres,
with Vercel KV / Upstash for guide access codes. Two feature flags gate the rollout:
`LUX_PHASE_1_ENABLED` (leads, slots, bookings) and `LUX_PHASE_2_ENABLED` (Retell calls,
Twilio SMS).

## Data flow

```mermaid
flowchart TD
    WEB["Web form"] --> LEAD["/api/lead"]
    CALL["Phone call"] --> RA["Retell voice agent (Anna)"]

    LEAD -->|"validate, rate-limit, honeypot, timing"| DB[("Supabase / Postgres")]
    LEAD -->|"photos + text"| TG["Telegram team chat"]
    LEAD -->|"Lead event, hashed PII"| META["Meta Conversions API"]
    LEAD -->|"fire-and-forget"| TRIG["/api/retell-trigger"]

    TRIG -->|"in business hours"| PLACE["placeCall via Retell SDK"]
    TRIG -->|"after hours"| PC[("pending_calls")]
    PC --> CRON["/api/cron-pending-calls (daily 13:00 UTC)"]
    CRON -->|"re-check ET hours"| PLACE
    PLACE --> RA

    RA --> AREA["/api/retell-tool/check-area"]
    RA --> AVAIL["/api/retell-tool/check-availability"]
    RA --> HANDOFF["/api/retell-tool/sms-handoff"]
    AVAIL --> SLOTS[["_slots + _hours engine"]]
    SLOTS --> DB
    HANDOFF -->|"SMS"| TW["Twilio"]
    HANDOFF -->|"alert"| TG
    HANDOFF -->|"tentative booking"| DB

    RA -->|"call_started / call_ended / call_analyzed"| WH["/api/retell-webhook (HMAC-SHA256)"]
    WH --> DB
    WH -->|"recording MP3"| TG

    TW -->|"delivery status"| TS["/api/twilio-status"]
    TS --> DB

    WEBUI["Booking widget"] --> BOOK["/api/booking"]
    BOOK --> SLOTS
    BOOK -->|"Schedule event"| META
    OPS["Team on Telegram"] --> TGWH["/api/telegram-webhook (grammy ops bot)"]
    TGWH --> SLOTS
    TGWH --> DB
```

## Components

### Entry points (`api/*.js`)

- **`lead.js`** Public POST. Origin allowlist, in-memory per-IP rate limit
  (5 / 10 min), honeypot field, minimum-time-on-page gate, field length caps, phone and
  email validation, and base64 photo parsing (up to 5, 800 KB each). On phase 1 it
  inserts a `leads` row; on phase 2 it fires `retell-trigger`. Fans out to Telegram
  (single photo, media group, or text) and Meta CAPI. Delivery success is decided by
  Telegram / Formspree only; CAPI is best-effort.
- **`booking.js`** GET lists a date's slots; POST creates a confirmed booking through the
  slot engine, then fires a best-effort Meta CAPI `Schedule` event and a Telegram notice.
  Gated by phase 1.
- **`retell-trigger.js`** Internal POST. Loads the lead and calls `maybeTrigger`, which
  places the call in business hours or queues it in `pending_calls` after hours.
- **`retell-webhook.js`** Retell lifecycle events. Verifies `X-Retell-Signature` as
  HMAC-SHA256 of the raw body against `RETELL_WEBHOOK_SECRET` (`bodyParser` disabled so
  the raw bytes survive). Upserts `call_events` and, on `call_ended`, downloads the
  recording and posts it to Telegram. Always returns 200 so Retell does not retry-spam.
- **`retell-tool/check-area.js`** Matches a city or ZIP against the Kent, OH service area
  (about a 20-mile radius). In-zone if either the city or the ZIP matches.
- **`retell-tool/check-availability.js`** Parses fuzzy date hints ("tomorrow", "this
  weekend", "next Friday", ISO dates) in ET, then returns the top 3 open slots with human
  labels.
- **`retell-tool/sms-handoff.js`** Sends the customer a Twilio SMS, logs an
  `sms_messages` row, sets the lead to `handoff`, optionally books a tentative slot, and
  alerts the team on Telegram.
- **`telegram-webhook.js`** grammy bot in webhook mode. Validates the Telegram secret
  token and restricts every command to the admin chat. Commands: `/today`, `/tomorrow`,
  `/leads`, `/book`, `/cancel`, `/block`, `/unblock`, `/pricing`, `/free`, `/help`.
- **`twilio-status.js`** Twilio message-status callback; updates `sms_messages.status` by
  `MessageSid`.
- **`cron-pending-calls.js`** Vercel cron at 13:00 UTC. Checks the `CRON_SECRET` bearer,
  re-confirms ET business hours (DST-safe), and drains up to 20 queued calls.
- **`admin.js`** Password-gated (constant-time compare) CRUD over guide access codes in KV.
- **`guide-auth.js`** Validates a personal access code against KV and increments usage.
- **`og.js`** Edge function that renders the 1200x630 Open Graph card.
- **`health.js`** Reports phase flags, env presence, and Supabase connectivity.

### Shared modules (`api/_*.js`)

- **`_supa.js`** Supabase service-role client singleton. Injects `ws` as the realtime
  transport because Node 20 on Vercel lacks a native WebSocket.
- **`_slots.js`** Slot engine. Materializes three slots per day (09:00 / 12:00 / 15:00
  ET) on first read, lists availability against confirmed bookings, and exposes
  `book`, `cancel`, `blockDate`, `unblockDate`, `nextFreeSlots`. A unique violation on the
  partial index returns `slot_taken` rather than throwing.
- **`_hours.js`** ET-aware business hours (`Intl.DateTimeFormat` with
  `America/New_York`), overridable via `BUSINESS_HOURS_JSON`.
- **`_retell.js`** Retell SDK wrapper. Builds dynamic variables for the call (first name,
  service, ballpark price by keyword, open-slots line), places outbound calls, and
  queues after-hours leads.
- **`_capi.js`** Meta Conversions API helper. SHA-256 hashes user data and dedups events
  by `event_id` (`Lead`, `Schedule`, `Purchase`).
- **`_kv.js`** Upstash REST helper (Vercel KV compatible) for hash and counter ops.
- **`_flags.js`** Reads `LUX_PHASE_<n>_ENABLED`; `requirePhase` returns 404 when a phase
  is off.

### Edge middleware (`middleware.js`)

Content negotiation. When a request for `/`, a service, area, or guide page sends
`Accept: text/markdown`, it rewrites to the matching `.md` file so AI agents get a
Markdown view.

## Data model (`supabase/migrations/`)

All tables have RLS enabled with zero policies, so only the service-role key reaches them.

| Table | Role |
|---|---|
| `leads` | Every inbound contact, source, photos metadata, Meta identifiers, status |
| `slots` | Three per date, unique on `(slot_date, slot_time)` |
| `bookings` | Confirmed bookings, partial unique index enforces one per slot |
| `call_events` | Retell call lifecycle: status, transcript, summary, recording, analysis |
| `pending_calls` | After-hours outbound-call queue, unique per lead |
| `sms_messages` | Twilio SMS log with delivery status by `twilio_sid` |
| `price_rules` | Price catalog (auto-derived or manual); the bot uses `active` rules only |
| `chat_messages_raw` | Historical FB/IG conversations used to bootstrap pricing |
| `escalations` | Cross-channel "bot unsure" events plus Telegram alert |

## Request security

- Public POSTs (`lead`, `booking`) enforce an origin allowlist plus an optional Vercel
  preview suffix from `VERCEL_PREVIEW_SUFFIX`.
- Retell webhooks require a valid HMAC signature.
- Telegram webhooks require the secret-token header and admin-chat match.
- Cron requires the `CRON_SECRET` bearer.
- Admin requires a constant-time password match.
- `vercel.json` sets HSTS, CSP, `X-Frame-Options: DENY`, a restrictive Permissions-Policy,
  and `no-store` plus `noindex` on all `/api/*` responses.
