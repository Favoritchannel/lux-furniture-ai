// POST /api/retell-tool/check-availability  body: {args: {date_hint?}}
// Returns top-3 open slots starting from the date hint (or today, ET).

import { requirePhase } from '../_flags.js';
import { nextFreeSlots, listAvailable } from '../_slots.js';
import { etDateString } from '../_hours.js';

function parseDateHint(hint) {
  const s = String(hint || '').toLowerCase().trim();
  if (!s) return null;

  // ISO?
  const iso = s.match(/(\d{4}-\d{2}-\d{2})/);
  if (iso) return new Date(iso[1] + 'T12:00:00Z');

  // Use ET day-of-week to match the customer's local calendar (Kent, OH).
  const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' });
  const nowDow = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[etFmt.format(new Date())];

  if (/day after tomorrow/.test(s)) { const d = new Date(); d.setUTCDate(d.getUTCDate() + 2); return d; }
  if (/tomorrow/.test(s))           { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d; }
  if (/today|right now|asap/.test(s)) return new Date();
  if (/next week/.test(s))          { const d = new Date(); d.setUTCDate(d.getUTCDate() + 7); return d; }
  if (/(this )?weekend|saturday or sunday/.test(s)) {
    // Nearest Saturday
    const delta = ((6 - nowDow + 7) % 7) || 7;
    const d = new Date(); d.setUTCDate(d.getUTCDate() + delta); return d;
  }

  // Weekday matching — accept "Friday", "this Friday", "next Friday", "nearest/coming/upcoming Friday".
  // All resolve to the SAME thing: the next occurrence of that weekday.
  const FULL = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
  const SHORT = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, tues: 2, thur: 4, thurs: 4 };
  const tokens = s.split(/[^a-z]+/).filter(Boolean);

  for (const tok of tokens) {
    if (FULL[tok] !== undefined || SHORT[tok] !== undefined) {
      const dow = FULL[tok] ?? SHORT[tok];
      let delta = (dow - nowDow + 7) % 7;
      if (delta === 0) delta = 7; // same day named → next week
      const d = new Date(); d.setUTCDate(d.getUTCDate() + delta);
      return d;
    }
  }
  return null;
}

function humanLabel(slotDate, slotTime) {
  // slot_date "YYYY-MM-DD", slot_time "HH:MM"
  const d = new Date(`${slotDate}T12:00:00Z`);
  const dayName = d.toLocaleString('en-US', { weekday: 'long' });
  const monthDay = d.toLocaleString('en-US', { month: 'long', day: 'numeric' });
  const [hh, mm] = slotTime.split(':');
  const h = parseInt(hh, 10);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = ((h + 11) % 12) + 1;
  return `${dayName} ${monthDay} at ${h12}${mm !== '00' ? `:${mm}` : ''} ${period}`;
}

export default async function handler(req, res) {
  if (!requirePhase(2, res)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const data = typeof req.body === 'object' && req.body ? req.body : {};
  const args = data.args || data.parameters || data;
  const hint = args.date_hint || args.date || '';

  try {
    let slots = [];
    const hinted = parseDateHint(hint);

    if (hinted) {
      // Try the hinted date first
      const dateStr = etDateString(hinted);
      const dayslots = await listAvailable(dateStr);
      slots = dayslots.filter((s) => s.available).map((s) => ({
        slot_id: s.id,
        date: s.slot_date,
        time: s.slot_time,
        label: humanLabel(s.slot_date, s.slot_time),
      }));
      // Pad with later days up to 3 if needed
      if (slots.length < 3) {
        const more = await nextFreeSlots(3 - slots.length, hinted);
        for (const s of more) {
          if (!slots.find((x) => x.slot_id === s.id)) {
            slots.push({ slot_id: s.id, date: s.slot_date, time: s.slot_time, label: humanLabel(s.slot_date, s.slot_time) });
          }
        }
      }
    } else {
      const more = await nextFreeSlots(3);
      slots = more.map((s) => ({ slot_id: s.id, date: s.slot_date, time: s.slot_time, label: humanLabel(s.slot_date, s.slot_time) }));
    }

    return res.status(200).json({ slots: slots.slice(0, 3) });
  } catch (e) {
    console.error('[check-availability]', e?.message || e);
    return res.status(200).json({ slots: [], error: 'lookup_failed' });
  }
}
