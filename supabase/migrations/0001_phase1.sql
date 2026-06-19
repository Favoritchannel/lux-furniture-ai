-- ─────────────────────────────────────────────────────────────────
-- Phase 1: Foundation — leads, slots, bookings, chat_messages_raw,
-- price_rules, escalations.
-- All tables created with RLS enabled and zero policies, so only
-- the service-role key (used by Vercel functions) can read/write.
-- ─────────────────────────────────────────────────────────────────

create extension if not exists pgcrypto;

-- ── LEADS ────────────────────────────────────────────────────────
create table if not exists public.leads (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  name         text not null,
  phone        text not null,
  email        text,
  service      text,
  message      text,
  source       text,                        -- contact-form | lead-popup | messenger | sms | thumbtack
  ip           text,
  user_agent   text,
  photos       jsonb not null default '[]'::jsonb,
  fbp          text,
  fbc          text,
  event_id     text,                        -- Meta CAPI event_id for dedup
  status       text not null default 'new', -- new | contacted | booked | won | lost
  notes        text
);
create index if not exists leads_created_at_idx on public.leads (created_at desc);
create index if not exists leads_status_idx     on public.leads (status);
create index if not exists leads_phone_idx      on public.leads (phone);

-- ── SLOTS ────────────────────────────────────────────────────────
-- 3 slots per date (09:00, 12:00, 15:00 ET). Rows materialized lazily
-- on first `listAvailable(date)` call.
create table if not exists public.slots (
  id          uuid primary key default gen_random_uuid(),
  slot_date   date not null,
  slot_time   time not null,                -- 09:00:00 | 12:00:00 | 15:00:00
  blocked     boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (slot_date, slot_time)
);
create index if not exists slots_date_idx on public.slots (slot_date);

-- ── BOOKINGS ─────────────────────────────────────────────────────
create table if not exists public.bookings (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null references public.leads (id) on delete cascade,
  slot_id      uuid not null references public.slots (id) on delete restrict,
  created_at   timestamptz not null default now(),
  status       text not null default 'confirmed', -- confirmed | cancelled | completed | no_show
  source       text,                        -- form | retell | messenger | telegram | sms
  notes        text
);
-- One active confirmed booking per slot (partial unique index)
create unique index if not exists bookings_active_slot_uidx
  on public.bookings (slot_id) where status = 'confirmed';
create index if not exists bookings_lead_idx on public.bookings (lead_id);

-- ── CHAT_MESSAGES_RAW ────────────────────────────────────────────
-- Source-of-truth dump of historical FB/IG conversations.
-- Used by scripts/derive-pricing-rules.mjs to bootstrap price_rules.
create table if not exists public.chat_messages_raw (
  id          bigserial primary key,
  platform    text not null,                -- fb | ig
  thread_id   text not null,
  sender_id   text,
  sender_role text,                         -- customer | page
  message     text,
  attachments jsonb,
  sent_at     timestamptz,
  fetched_at  timestamptz not null default now(),
  unique (platform, thread_id, sent_at, sender_id)
);
create index if not exists chat_messages_raw_thread_idx on public.chat_messages_raw (platform, thread_id, sent_at);

-- ── PRICE_RULES ──────────────────────────────────────────────────
-- Either auto-derived from chat history or created/promoted manually.
-- Bot/Retell only consume rules with status='active'.
create table if not exists public.price_rules (
  id            uuid primary key default gen_random_uuid(),
  rule_key      text unique not null,       -- e.g. 'sofa_2seater', 'sectional_5seater'
  display_name  text not null,
  category      text,                       -- sofa | sectional | mattress | leather | rug | auto | commercial | addon
  base_price_cents integer,
  surcharges    jsonb not null default '[]'::jsonb,
  -- surcharges shape: [{condition:'pet_odor', label:'Pet odor', add_cents:5000}, ...]
  source        text not null default 'derived', -- derived | manual
  confidence    numeric,
  status        text not null default 'draft',   -- draft | active | archived
  examples      jsonb,                      -- raw chat excerpts for traceability
  notes         text,
  updated_at    timestamptz not null default now()
);
create index if not exists price_rules_status_idx on public.price_rules (status);

-- ── ESCALATIONS ──────────────────────────────────────────────────
-- Shared by all phases (Retell, SMS, Messenger). Whenever bot is unsure
-- → row here + Telegram alert.
create table if not exists public.escalations (
  id          bigserial primary key,
  lead_id     uuid references public.leads (id) on delete set null,
  source      text not null,                -- retell | sms | messenger
  reason      text,
  payload     jsonb,
  resolved    boolean not null default false,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists escalations_unresolved_idx on public.escalations (resolved, created_at desc);

-- ── RLS lock (service role bypasses) ─────────────────────────────
alter table public.leads             enable row level security;
alter table public.slots             enable row level security;
alter table public.bookings          enable row level security;
alter table public.chat_messages_raw enable row level security;
alter table public.price_rules       enable row level security;
alter table public.escalations       enable row level security;

-- ── Update trigger for price_rules.updated_at ────────────────────
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists price_rules_touch on public.price_rules;
create trigger price_rules_touch
  before update on public.price_rules
  for each row execute function public.touch_updated_at();
