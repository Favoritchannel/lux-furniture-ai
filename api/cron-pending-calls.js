// Vercel Cron — fires at 13:00 UTC daily (≈09:00 ET, DST-safe re-check).
// Drains pending_calls into placeCall().

import { phaseEnabled } from './_flags.js';
import { supa } from './_supa.js';
import { etParts, inBusinessHours } from './_hours.js';
import { placeCall } from './_retell.js';

export default async function handler(req, res) {
  if (!phaseEnabled(2)) return res.status(200).json({ skipped: 'phase 2 disabled' });

  // Vercel injects Authorization: Bearer <CRON_SECRET> on scheduled invocations.
  const expected = process.env.CRON_SECRET;
  if (expected) {
    const got = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (got !== expected) return res.status(401).json({ error: 'unauthorized' });
  }

  if (!inBusinessHours()) {
    const { weekday, hour } = etParts();
    return res.status(200).json({ skipped: `outside business hours (${weekday} ${hour}:00 ET)` });
  }

  const { data: queued, error } = await supa()
    .from('pending_calls')
    .select('id, lead_id, created_at')
    .order('created_at', { ascending: true })
    .limit(20);
  if (error) return res.status(500).json({ error: error.message });
  if (!queued?.length) return res.status(200).json({ drained: 0 });

  let placed = 0, failed = 0;
  for (const row of queued) {
    const { data: lead, error: lErr } = await supa()
      .from('leads')
      .select('id, name, phone, service, photos, status')
      .eq('id', row.lead_id)
      .single();
    if (lErr || !lead) {
      await supa().from('pending_calls').delete().eq('id', row.id);
      failed += 1;
      continue;
    }
    try {
      await placeCall(lead);
      await supa().from('pending_calls').delete().eq('id', row.id);
      placed += 1;
    } catch (e) {
      console.error('[cron place]', lead.id, e?.message || e);
      failed += 1;
    }
  }

  return res.status(200).json({ drained: placed, failed });
}
