// Retell SDK wrapper — used by api/retell-trigger.js and api/cron-pending-calls.js.
// Builds dynamic variables for the outbound call from a lead row.

import Retell from 'retell-sdk';
import { supa } from './_supa.js';
import { inBusinessHours } from './_hours.js';
import { nextFreeSlots } from './_slots.js';

let _client = null;
function client() {
  if (_client) return _client;
  const apiKey = process.env.RETELL_API_KEY;
  if (!apiKey) throw new Error('RETELL_API_KEY not configured');
  _client = new Retell({ apiKey });
  return _client;
}

// Map free-form service text → ballpark price in USD (string for the prompt).
// These match site pricing tiers: $79 / $199 / $349.
export function priceFromService(serviceRaw) {
  const s = String(serviceRaw || '').toLowerCase();
  if (/(whole.?home|full.?(home|house|restore))/.test(s)) return '349';
  if (/(home.?revival|three|3|several|multiple|set|living.?room)/.test(s)) return '199';
  if (/(sofa|couch|sectional|mattress|chair|armchair|recliner|auto|car|leather|upholstery)/.test(s)) return '79';
  return '79';
}

export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

// Build a human-readable list of open slots Anna can quote from the prompt
// without a tool round-trip. Up to ~9 slots covers the next ~3 days.
export async function buildFreeSlotsLine(count = 9) {
  try {
    const slots = await nextFreeSlots(count);
    if (!slots.length) return 'No open slots in the next two weeks — Anna should say "looks tight, let me have the team text you options".';
    return slots.map((s) => {
      const [hh, mm] = s.slot_time.split(':');
      const h = parseInt(hh, 10);
      const period = h >= 12 ? 'PM' : 'AM';
      const h12 = ((h + 11) % 12) + 1;
      const d = new Date(`${s.slot_date}T12:00:00Z`);
      const day = d.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      return `${day} at ${h12}${mm !== '00' ? `:${mm}` : ''} ${period} [id:${s.id}]`;
    }).join('; ');
  } catch (e) {
    console.error('[buildFreeSlotsLine]', e?.message || e);
    return 'Calendar lookup failed — Anna should say "let me have the team text you the options".';
  }
}

export async function dynamicVarsForLead(lead) {
  const free_slots = await buildFreeSlotsLine(9);
  return {
    name: firstName(lead.name),
    service: String(lead.service || 'furniture cleaning'),
    ballpark_price: priceFromService(lead.service),
    has_photos: lead.photos?.length ? 'yes' : 'no',
    lead_id: String(lead.id),
    free_slots,
    special_note: '',
  };
}

// Place an outbound call via Retell. Inserts a 'queued' row into call_events.
export async function placeCall(lead) {
  const fromNumber = process.env.RETELL_FROM_NUMBER;
  const agentId = process.env.RETELL_AGENT_ID;
  if (!fromNumber || !agentId) {
    throw new Error('RETELL_FROM_NUMBER or RETELL_AGENT_ID not configured');
  }
  if (!lead.phone) throw new Error('lead has no phone');

  const toNumber = normalizeE164(lead.phone);
  const dynamicVars = await dynamicVarsForLead(lead);

  const call = await client().call.createPhoneCall({
    from_number: fromNumber,
    to_number: toNumber,
    override_agent_id: agentId,
    retell_llm_dynamic_variables: dynamicVars,
  });

  const callId = call.call_id || null;
  // Persist initial row.
  await supa()
    .from('call_events')
    .insert({
      lead_id: lead.id,
      retell_call_id: callId,
      status: 'queued',
      direction: 'outbound',
      from_e164: fromNumber,
      to_e164: toNumber,
      dynamic_vars: dynamicVars,
    });

  return { call_id: callId, to_number: toNumber };
}

// Triggered after Phase 1 lead INSERT. Returns {placed:bool, deferred:bool}.
export async function maybeTrigger(lead) {
  if (!lead?.id || !lead?.phone) return { placed: false, deferred: false, reason: 'missing lead/phone' };
  if (inBusinessHours()) {
    try {
      const r = await placeCall(lead);
      return { placed: true, deferred: false, ...r };
    } catch (e) {
      console.error('[retell placeCall]', e?.message || e);
      return { placed: false, deferred: false, error: String(e?.message || e) };
    }
  }
  // After hours → queue
  await supa()
    .from('pending_calls')
    .upsert({ lead_id: lead.id, scheduled_for: nextBusinessHourStart() }, { onConflict: 'lead_id', ignoreDuplicates: true });
  return { placed: false, deferred: true };
}

function normalizeE164(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  return raw.startsWith('+') ? raw : `+${digits}`;
}

function nextBusinessHourStart() {
  // Best-effort: next 09:00 ET. Cron will reconfirm on actual drain.
  const d = new Date();
  d.setUTCHours(d.getUTCHours() + 12);
  return d.toISOString();
}
