-- ─────────────────────────────────────────────────────────────────
-- Phase 2: Retell calls + Twilio SMS handoff
-- ─────────────────────────────────────────────────────────────────

-- ── CALL_EVENTS ──────────────────────────────────────────────────
create table if not exists public.call_events (
  id              bigserial primary key,
  lead_id         uuid references public.leads(id) on delete set null,
  retell_call_id  text unique,
  status          text,                       -- queued | ongoing | ended | error
  direction       text,                       -- inbound | outbound
  from_e164       text,
  to_e164         text,
  duration_sec    int,
  transcript      text,
  summary         text,
  recording_url   text,
  call_analysis   jsonb,
  dynamic_vars    jsonb,
  created_at      timestamptz not null default now(),
  ended_at        timestamptz
);
create index if not exists call_events_lead_idx     on public.call_events(lead_id);
create index if not exists call_events_status_idx   on public.call_events(status, created_at desc);

-- ── PENDING_CALLS (after-hours queue) ────────────────────────────
create table if not exists public.pending_calls (
  id             bigserial primary key,
  lead_id        uuid references public.leads(id) on delete cascade unique,
  scheduled_for  timestamptz,
  created_at     timestamptz not null default now()
);

-- ── SMS_MESSAGES ─────────────────────────────────────────────────
create table if not exists public.sms_messages (
  id          bigserial primary key,
  lead_id     uuid references public.leads(id) on delete set null,
  direction   text not null,                  -- outbound | inbound
  from_e164   text,
  to_e164     text,
  body        text,
  media_urls  jsonb,
  twilio_sid  text unique,
  kind        text,                           -- handoff | reminder | reactivation | photo_request
  status      text,                           -- queued | sent | delivered | failed
  error_code  text,
  created_at  timestamptz not null default now()
);
create index if not exists sms_messages_lead_idx on public.sms_messages(lead_id);

-- ── ESCALATIONS (shared with Phase 3 too) ────────────────────────
-- May already exist from earlier discussion; CREATE IF NOT EXISTS makes it safe.
create table if not exists public.escalations (
  id          bigserial primary key,
  lead_id     uuid references public.leads(id) on delete set null,
  source      text not null,                  -- retell | sms | messenger
  reason      text,
  payload     jsonb,
  resolved    boolean not null default false,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists escalations_unresolved_idx on public.escalations(resolved, created_at desc);

-- ── LEADS extra columns used by Phase 2 ──────────────────────────
alter table public.leads add column if not exists last_contact_at timestamptz;

-- ── RLS (service-role only) ──────────────────────────────────────
alter table public.call_events    enable row level security;
alter table public.pending_calls  enable row level security;
alter table public.sms_messages   enable row level security;
alter table public.escalations    enable row level security;
