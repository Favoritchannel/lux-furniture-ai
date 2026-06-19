// Quick health check — env presence + Supabase connectivity.
// Returns 200 always; problems surface in the JSON body.

import { phaseEnabled } from './_flags.js';

export default async function handler(req, res) {
  const result = {
    ok: true,
    phases: { 1: phaseEnabled(1), 2: phaseEnabled(2), 3: phaseEnabled(3), 4: phaseEnabled(4) },
    env_present: {
      SUPABASE_URL: !!process.env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
      ANTHROPIC_API_KEY: !!process.env.ANTHROPIC_API_KEY,
      TELEGRAM_BOT_TOKEN: !!process.env.TELEGRAM_BOT_TOKEN || !!process.env.Telegram_API_KEY,
      META_PAGE_ACCESS_TOKEN: !!process.env.META_PAGE_ACCESS_TOKEN,
      ALLOWED_ORIGIN_value: process.env.ALLOWED_ORIGIN || '(empty)',
    },
    supabase: { ok: null, error: null },
  };

  try {
    const { supa } = await import('./_supa.js');
    const { data, error } = await supa()
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .limit(1);
    if (error) {
      result.supabase.ok = false;
      result.supabase.error = error.message;
    } else {
      result.supabase.ok = true;
    }
  } catch (e) {
    result.supabase.ok = false;
    result.supabase.error = e.message;
  }

  return res.status(200).json(result);
}
