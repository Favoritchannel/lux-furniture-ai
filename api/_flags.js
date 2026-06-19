// Feature flag helper. Phases are gated by LUX_PHASE_<n>_ENABLED=true.
// Flag flips in Vercel UI propagate within ~30s, no redeploy needed.

export function phaseEnabled(n) {
  return String(process.env[`LUX_PHASE_${n}_ENABLED`] || '').toLowerCase() === 'true';
}

export function requirePhase(n, res) {
  if (phaseEnabled(n)) return true;
  res.status(404).json({ error: `phase ${n} disabled` });
  return false;
}
