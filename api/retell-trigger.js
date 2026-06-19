// POST /api/retell-trigger  body: {lead_id}
// Internal endpoint, fire-and-forget from api/lead.js after Phase 1 INSERT.
// Gated by LUX_PHASE_2_ENABLED.

import { requirePhase } from './_flags.js';
import { supa } from './_supa.js';
import { maybeTrigger } from './_retell.js';

export default async function handler(req, res) {
  if (!requirePhase(2, res)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const data = typeof req.body === 'object' && req.body ? req.body : {};
  const leadId = String(data.lead_id || '').trim();
  if (!leadId) return res.status(400).json({ error: 'lead_id required' });

  try {
    const { data: lead, error } = await supa()
      .from('leads')
      .select('id, name, phone, service, photos, status')
      .eq('id', leadId)
      .single();
    if (error || !lead) return res.status(404).json({ error: 'lead_not_found' });

    const result = await maybeTrigger(lead);
    return res.status(200).json({ ok: true, ...result });
  } catch (e) {
    console.error('[retell-trigger]', e?.message || e);
    return res.status(500).json({ error: 'internal', _debug: String(e?.message || e) });
  }
}
