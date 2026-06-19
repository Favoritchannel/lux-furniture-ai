// POST /api/retell-tool/check-area  body: {name, args: {city}, call: {...}}
// Retell calls this when Anna invokes the `check_service_area` function.

import { requirePhase } from '../_flags.js';

const SERVICE_AREA = new Set([
  'kent', 'stow', 'hudson', 'cuyahoga falls', 'ravenna',
  'aurora', 'streetsboro', 'tallmadge', 'munroe falls',
  'silver lake', 'twinsburg', 'akron', 'brimfield',
  'mogadore', 'rootstown', 'mantua', 'shalersville',
]);
const ZIP_PREFIXES = ['44240', '44241', '44242', '44243', '44260', '44266', '44272', '44278', '44288', '44224', '44264', '44286', '44685', '44067'];

function normalize(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

export default async function handler(req, res) {
  if (!requirePhase(2, res)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const data = typeof req.body === 'object' && req.body ? req.body : {};
  const args = data.args || data.parameters || data;
  const cityRaw = args.city || args.location || '';
  const zipRaw = args.zip || '';
  const normalized = normalize(`${cityRaw} ${zipRaw}`);

  // Detect zip in the input
  const zipMatch = normalized.match(/\b(\d{5})\b/);
  const zip = zipMatch?.[1] || null;
  const zipInZone = zip ? ZIP_PREFIXES.includes(zip) : null;

  // Detect city in the input (partial match — "I'm in Kent Ohio" → kent)
  let cityMatched = null;
  for (const city of SERVICE_AREA) {
    if (normalized.includes(city)) { cityMatched = city; break; }
  }

  // In-zone if EITHER city OR zip matches.
  // This avoids false negatives like "Kent 12345" (wrong zip but right city).
  const inZone = !!cityMatched || zipInZone === true;

  return res.status(200).json({
    in_zone: inZone,
    normalized_city: cityMatched || normalized,
    zip: zip,
    zip_match: zipInZone,
    city_match: !!cityMatched,
    nearest_city_in_zone: inZone ? cityMatched || 'Kent' : 'Kent',
    reason: inZone
      ? (cityMatched ? `city "${cityMatched}" in service area` : `zip ${zip} in service area`)
      : (zip ? `neither city nor zip ${zip} in service area (~20mi radius around Kent OH)` : 'city not in service area'),
  });
}
