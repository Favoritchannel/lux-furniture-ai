# Lux Furniture Cleaning: AI Voice Receptionist & Lead-Automation Backend

Serverless backend that turns inbound phone calls and web-form leads into booked cleaning jobs with almost no human touch.

![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=nodedotjs&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-Serverless%20Functions-000000?logo=vercel&logoColor=white)
![Retell AI](https://img.shields.io/badge/Retell%20AI-Voice%20Agent-6E56CF)
![Supabase](https://img.shields.io/badge/Supabase-Postgres-3ECF8E?logo=supabase&logoColor=white)
![Twilio](https://img.shields.io/badge/Twilio-SMS-F22F46?logo=twilio&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4?logo=telegram&logoColor=white)
![Meta CAPI](https://img.shields.io/badge/Meta-Conversions%20API-0866FF?logo=meta&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-e2e-2EAD33?logo=playwright&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue)

**Live:** [luxfurniturecleaning.com](https://luxfurniturecleaning.com) (Kent, OH)

## What it does

A web lead or an inbound phone call arrives. Within seconds the system qualifies the
contact, checks the service area and live calendar, books a slot, and fans the result
out to the team on Telegram and to the customer on SMS.

- **AI voice receptionist (Retell).** During business hours a new lead triggers an
  outbound AI call ("Anna") within about 30 seconds. Mid-conversation the agent calls
  back into this backend to check the service area, quote real open slots, and hand off
  to a human by SMS. After hours the call is queued and drained by a daily cron.
- **Lead pipeline.** Web-form submissions are validated, rate-limited, screened for
  bots (honeypot + timing), stored in Postgres, and pushed to Telegram with any uploaded
  photos attached. A server-side Meta Conversions API `Lead` event fires for ad attribution.
- **Booking + calendar.** A slot engine materializes three slots per day (09:00 / 12:00 /
  15:00 ET) on demand and enforces one confirmed booking per slot with a partial unique
  index. The team runs the calendar over Telegram commands.

The marketing frontend, business content, and helper scripts live elsewhere. This repo
is the backend and AI-integration layer only. Every credential is read from environment
variables (see [`.env.example`](.env.example)). No real key ships here.

## Architecture

```
 Phone call ─▶ Retell voice agent ─▶ /api/retell-tool/{check-area,check-availability,sms-handoff}
                    │                          │
                    ▼                          ▼
            /api/retell-webhook  ───▶  Supabase / Postgres  ◀── _slots, _hours, _supa
            (HMAC-verified)                    ▲
                                               │
 Web form ─▶ /api/lead ─▶ validate/dedupe ─────┤─▶ Telegram (leads, recordings, ops bot)
                    │                           │
                    ├─▶ /api/retell-trigger ─▶ outbound AI call (business hours)
                    │        └─ after hours ─▶ pending_calls ─▶ /api/cron-pending-calls (daily)
                    └─▶ Meta CAPI (_capi)     Twilio SMS ◀─ /api/retell-tool/sms-handoff
                                                             /api/twilio-status (delivery)
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full data flow and table map.

## Tech stack

- **Runtime:** Node.js 20, Vercel serverless functions, ES modules
- **AI / voice:** Retell SDK (voice agent + custom tools), Anthropic SDK
- **Telephony:** Twilio (SMS handoff and status callbacks)
- **Data:** Supabase / Postgres (`@supabase/supabase-js`, RLS-locked to the service role), Vercel KV / Upstash
- **Messaging:** Telegram Bot API (`grammy`) for lead delivery and an ops command bot
- **Marketing:** Meta Conversions API (server-side, SHA-256 hashed user data, event dedup)
- **Images:** `@vercel/og` for the dynamic Open Graph card
- **Testing:** Playwright (e2e)

## Key features

- **HMAC-verified webhooks.** Retell webhooks are checked with HMAC-SHA256 over the raw
  request body (`api/retell-webhook.js`). Raw-body parsing is handled manually because
  Vercel's default JSON parser would break the signature.
- **Availability engine.** `api/_slots.js` and `api/_hours.js` compute bookable slots
  from ET business hours, materialize slot rows lazily, and are callable by both the web
  UI and the voice agent. `check-availability` parses fuzzy date hints like "tomorrow",
  "this weekend", or "next Friday".
- **Idempotent, multi-channel lead handling.** `api/lead.js` runs origin checks, in-memory
  rate limiting, a honeypot, a minimum-time-on-page gate, field caps, phone/email
  validation, base64 photo parsing, DB insert, and fan-out to Telegram + Meta CAPI from a
  single entry point. Analytics failures never fail the request.
- **Feature-flagged rollout.** `api/_flags.js` gates phase-1 (leads/slots/bookings) and
  phase-2 (Retell + Twilio) behind `LUX_PHASE_*_ENABLED` env vars that flip in the Vercel
  UI with no redeploy.
- **Constant-time admin auth.** `api/admin.js` compares the admin password with
  `crypto.timingSafeEqual`, fails closed when the env var is unset, and adds a delay on
  mismatch to slow brute force.
- **After-hours call queue.** Leads outside business hours land in `pending_calls` and a
  Vercel cron (13:00 UTC daily) re-checks ET hours before draining them into outbound calls.
- **Postgres schema with RLS.** Tables ship with row-level security enabled and zero
  policies, so only the service-role key used by the functions can read or write. See
  `supabase/migrations/`.

## Endpoints

| Route | Purpose |
|---|---|
| `api/lead.js` | Web-lead intake: validate, dedupe, store, notify, track |
| `api/booking.js` | List slots for a date / create a confirmed booking |
| `api/retell-webhook.js` | Retell call lifecycle, HMAC-verified, pushes recordings to Telegram |
| `api/retell-trigger.js` | Place an outbound AI call for a lead (internal) |
| `api/retell-tool/check-area.js` | Service-area check the voice agent calls mid-call |
| `api/retell-tool/check-availability.js` | Top-3 open slots from a fuzzy date hint |
| `api/retell-tool/sms-handoff.js` | Twilio SMS to customer + Telegram alert + tentative booking |
| `api/telegram-webhook.js` | Ops bot commands (today, leads, book, cancel, block, pricing) |
| `api/twilio-status.js` | Twilio delivery-status callbacks |
| `api/cron-pending-calls.js` | Daily drain of the after-hours call queue |
| `api/og.js` | Dynamic Open Graph image (edge) |
| `api/admin.js` | Password-gated guide access-code admin |
| `api/health.js` | Env presence + Supabase connectivity check |

## Run locally

```bash
cp .env.example .env    # fill in your own keys
npm install
```

Run the serverless functions locally with the Vercel CLI:

```bash
vercel dev              # serves /api/* on http://localhost:3000
```

Run the Playwright e2e suite against a deployed URL (the local static-server helper is
not part of this repo):

```bash
PLAYWRIGHT_BASE_URL=https://luxfurniturecleaning.com npm run test:e2e
```

Other scripts: `npm run test:e2e:ui` (Playwright UI mode), `npm run test:e2e:headed`.

Apply the database schema by running the files in `supabase/migrations/` (0001, then
0002) against your Supabase / Postgres instance.

## Author

Built by Artem Tsubanov ([github.com/Favoritchannel](https://github.com/Favoritchannel)).
Solo build: Postgres schema, every serverless function, the Retell / Twilio / Telegram /
Supabase / Meta CAPI integrations, the availability engine and lead pipeline, and
Playwright e2e coverage, shipped to production on Vercel.

## License

[MIT](LICENSE) © 2026 Artem Tsubanov
