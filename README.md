# Lux Furniture Cleaning — AI Voice Receptionist & Lead-Automation Backend

Serverless backend powering a production furniture-cleaning business site
([luxfurniturecleaning.com](https://luxfurniturecleaning.com), Kent OH). It turns
inbound phone calls and web leads into booked jobs with almost no human touch:

- **AI voice receptionist** (Retell) answers calls, qualifies the caller, checks the
  service area and live availability, books a slot, and hands off to SMS when a human
  is needed.
- **Lead pipeline** captures web-form leads, validates and de-dupes them, and pushes a
  formatted notification to the team's Telegram chat — with Meta Conversions API
  server-side tracking for ad attribution.
- **Ops** runs on Vercel serverless functions + cron, backed by Postgres (Supabase) and
  Vercel KV for hours/slots.

> **Scope of this repo.** This is the **backend / AI-integration layer** only. The
> marketing frontend, client business content, internal automation scripts, and all
> secrets are intentionally excluded. Every credential is read from environment
> variables — see [`.env.example`](.env.example). Nothing here ships a real key.

## Architecture

```
 Phone call ──▶ Retell voice agent ──▶ /api/retell-tool/* (check-area, check-availability, sms-handoff)
                      │                         │
                      ▼                         ▼
              /api/retell-webhook        Supabase (Postgres)  ◀── /api/_supa, _slots, _hours, _kv
              (HMAC-verified)                   ▲
                      │                         │
                      ▼                         │
 Web form ──▶ /api/lead ──▶ validate/dedupe ──▶┘──▶ Telegram (/api/telegram-webhook)
                      │                                     │
                      └──▶ Meta CAPI (/api/_capi)           └──▶ Twilio SMS (/api/twilio-status)
                                                            
 Daily cron ──▶ /api/cron-pending-calls (follow-up on un-actioned leads)
```

## Stack

- **Runtime:** Node.js 20, Vercel serverless functions (ES modules)
- **AI / voice:** Retell SDK (voice agent + custom tools), Anthropic SDK
- **Telephony:** Twilio (SMS handoff + status callbacks)
- **Data:** Supabase / Postgres (`pg`), Vercel KV for hours & booking slots
- **Messaging:** Telegram Bot API (`grammy`) for lead delivery
- **Marketing:** Meta Conversions API (server-side events)
- **Images:** `@vercel/og` for dynamic OG cards
- **Testing:** Playwright (e2e)

## Notable engineering

- **Webhook security** — Retell webhooks verified with HMAC-SHA256 over the raw body
  (`api/retell-webhook.js`); raw-body parsing handled manually since Vercel's default
  JSON parser would break the signature.
- **Constant-time admin auth** — `/api/admin` compares the admin password in constant
  time and fails closed if the env var is unset.
- **Feature flags** (`api/_flags.js`) gate phase-2 functionality without redeploys.
- **Availability engine** (`api/_slots.js`, `api/_hours.js`) computes bookable slots
  from business hours stored in KV, callable both by the web UI and the voice agent.
- **Idempotent lead handling** (`api/lead.js`) — validation, de-duplication, and
  multi-channel fan-out (DB + Telegram + Meta CAPI) from a single entry point.

## Endpoints

| Route | Purpose |
|---|---|
| `api/lead.js` | Web-lead intake → validate, dedupe, store, notify |
| `api/booking.js` | Create/confirm a booking |
| `api/retell-webhook.js` | Retell call lifecycle (HMAC-verified) |
| `api/retell-trigger.js` | Place an outbound AI call |
| `api/retell-tool/*` | Tools the voice agent calls mid-conversation |
| `api/telegram-webhook.js` | Telegram bot updates / team actions |
| `api/twilio-status.js` | Twilio delivery status callbacks |
| `api/cron-pending-calls.js` | Daily follow-up on un-actioned leads |
| `api/og.js` | Dynamic Open Graph images |
| `api/admin.js` | Password-gated admin actions |

## My role

Solo builder — designed the Postgres schema (`supabase/migrations`), wrote every
serverless function, integrated Retell / Twilio / Telegram / Supabase / Meta CAPI,
built the availability engine and lead pipeline, added Playwright e2e coverage, and
shipped it to production on Vercel.

## Run locally

```bash
cp .env.example .env   # fill in your own keys
npm install
npm run test:e2e       # Playwright e2e
```
