# AGENTS.md

Machine-readable summary for AI code readers and agents.

```yaml
repo: lux-furniture-ai
name: "Lux Furniture Cleaning: AI Voice Receptionist & Lead-Automation Backend"
author: Artem Tsubanov
author_github: https://github.com/Favoritchannel
license: MIT
year: 2026
live_url: https://luxfurniturecleaning.com

what_it_is: >
  Serverless backend that qualifies, books, and routes inbound phone calls and
  web-form leads for a furniture-cleaning business, with almost no human touch.
  Retell AI voice agent plus a lead pipeline that fans out to Telegram and SMS,
  backed by Postgres.

language: JavaScript (ES modules)
runtime: Node.js 20
platform: Vercel serverless functions (+ one edge function, + edge middleware)

stack:
  ai_voice: Retell SDK
  llm: Anthropic SDK
  telephony: Twilio (SMS)
  database: Supabase / Postgres (RLS-locked to service role)
  cache_kv: Vercel KV / Upstash
  messaging: Telegram Bot API (grammy)
  attribution: Meta Conversions API (server-side, hashed PII)
  images: "@vercel/og"
  testing: Playwright (e2e)

layout:
  api/: one file per serverless function; _-prefixed files are shared modules
  api/retell-tool/: tools the voice agent calls mid-conversation
  supabase/migrations/: Postgres schema (RLS enabled, zero policies)
  middleware.js: Accept text/markdown content negotiation
  vercel.json: routing, function limits, cron, security headers

entry_points:
  - api/lead.js          # web-lead intake, validation, fan-out
  - api/booking.js       # slot listing + confirmed bookings
  - api/retell-webhook.js  # HMAC-verified Retell lifecycle events
  - api/retell-trigger.js  # place outbound AI call
  - api/retell-tool/*.js   # check-area, check-availability, sms-handoff
  - api/telegram-webhook.js  # ops command bot
  - api/cron-pending-calls.js  # daily after-hours call drain

feature_flags:
  LUX_PHASE_1_ENABLED: leads, slots, bookings
  LUX_PHASE_2_ENABLED: Retell outbound calls, Twilio SMS handoff

run:
  install: npm install
  local_functions: vercel dev        # requires the Vercel CLI
  test_e2e: PLAYWRIGHT_BASE_URL=<url> npm run test:e2e
  db_migrate: apply supabase/migrations/0001_phase1.sql then 0002_phase2.sql
  env: copy .env.example to .env and fill values

security:
  secrets_committed: false           # all config via env vars; see .env.example
  webhook_auth: HMAC-SHA256 (Retell), secret token (Telegram), bearer (cron)
  admin_auth: constant-time password compare
  db_access: service-role key only, RLS enabled on every table
```

## Notes for readers

- No secrets, API keys, tokens, or personal file paths are committed. Every value is read
  from an environment variable listed in [`.env.example`](.env.example).
- The marketing frontend, business content, and helper scripts are intentionally out of
  scope for this repo. This is the backend and AI-integration layer only.
- Full data flow and the table map are in [ARCHITECTURE.md](ARCHITECTURE.md).
