// Slot engine — Mon-Sun, 3 slots/day at 09:00/12:00/15:00 ET, ~3h each.
// Rows in `slots` table are materialized lazily on first listAvailable(date) call.

import { supa } from './_supa.js';

export const SLOT_TIMES = ['09:00:00', '12:00:00', '15:00:00'];

function ensureDateString(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  if (d instanceof Date) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  throw new Error('invalid date');
}

// Make sure all 3 slot rows exist for a given date; idempotent.
async function materializeSlots(date) {
  const rows = SLOT_TIMES.map((slot_time) => ({ slot_date: date, slot_time, blocked: false }));
  const { error } = await supa()
    .from('slots')
    .upsert(rows, { onConflict: 'slot_date,slot_time', ignoreDuplicates: true });
  if (error) throw error;
}

export async function listAvailable(dateInput) {
  const date = ensureDateString(dateInput);
  await materializeSlots(date);
  const { data: slots, error } = await supa()
    .from('slots')
    .select('id, slot_date, slot_time, blocked')
    .eq('slot_date', date)
    .order('slot_time', { ascending: true });
  if (error) throw error;

  // Bookings that occupy slots on this date.
  const slotIds = slots.map((s) => s.id);
  let busy = new Set();
  if (slotIds.length) {
    const { data: bookings, error: bErr } = await supa()
      .from('bookings')
      .select('slot_id')
      .in('slot_id', slotIds)
      .eq('status', 'confirmed');
    if (bErr) throw bErr;
    busy = new Set(bookings.map((b) => b.slot_id));
  }

  return slots.map((s) => ({
    id: s.id,
    slot_date: s.slot_date,
    slot_time: s.slot_time.slice(0, 5),  // HH:MM
    available: !s.blocked && !busy.has(s.id),
  }));
}

// Next N free slots starting from `fromDate` (default today, ET).
export async function nextFreeSlots(count = 3, fromDate = new Date()) {
  const out = [];
  let d = new Date(fromDate);
  for (let i = 0; i < 30 && out.length < count; i++) {
    const slots = await listAvailable(d);
    for (const s of slots) {
      if (s.available && out.length < count) out.push(s);
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export async function book({ slotId, leadId, source = 'form', notes = null }) {
  const { data, error } = await supa()
    .from('bookings')
    .insert({ slot_id: slotId, lead_id: leadId, source, notes, status: 'confirmed' })
    .select('id, slot_id, lead_id, status, created_at')
    .single();
  if (error) {
    // Unique violation on partial index → slot already taken
    if (error.code === '23505') return { ok: false, error: 'slot_taken' };
    throw error;
  }
  // Mark lead as booked
  await supa().from('leads').update({ status: 'booked' }).eq('id', leadId);
  return { ok: true, booking: data };
}

export async function cancel(bookingId) {
  const { data, error } = await supa()
    .from('bookings')
    .update({ status: 'cancelled' })
    .eq('id', bookingId)
    .select('id, lead_id, slot_id, status')
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, booking: data };
}

export async function blockDate(date) {
  const d = ensureDateString(date);
  await materializeSlots(d);
  const { error } = await supa()
    .from('slots').update({ blocked: true }).eq('slot_date', d);
  if (error) throw error;
  return { ok: true };
}

export async function unblockDate(date) {
  const d = ensureDateString(date);
  const { error } = await supa()
    .from('slots').update({ blocked: false }).eq('slot_date', d);
  if (error) throw error;
  return { ok: true };
}

export async function getSlotById(id) {
  const { data, error } = await supa()
    .from('slots').select('id, slot_date, slot_time, blocked').eq('id', id).single();
  if (error) return null;
  return data;
}
