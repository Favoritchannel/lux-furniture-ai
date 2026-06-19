// Business hours helper (ET timezone aware).
// BUSINESS_HOURS_JSON env example:
//   {"mon":[8,19],"tue":[8,19],"wed":[8,19],"thu":[8,19],"fri":[8,19],"sat":[9,17],"sun":[10,16]}

const DEFAULT_HOURS = {
  mon: [8, 19], tue: [8, 19], wed: [8, 19], thu: [8, 19], fri: [8, 19],
  sat: [9, 17], sun: [10, 16],
};
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function loadHours() {
  const raw = process.env.BUSINESS_HOURS_JSON;
  if (!raw) return DEFAULT_HOURS;
  try { return { ...DEFAULT_HOURS, ...JSON.parse(raw) }; }
  catch { return DEFAULT_HOURS; }
}

// Return {hour, weekday} in America/New_York for a given Date (defaults to now).
export function etParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short', hour: 'numeric', hour12: false, minute: 'numeric',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    weekday: parts.weekday.toLowerCase().slice(0, 3),
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
  };
}

export function inBusinessHours(date = new Date()) {
  const { weekday, hour } = etParts(date);
  const hours = loadHours();
  const range = hours[weekday];
  if (!range) return false;
  const [open, close] = range;
  return hour >= open && hour < close;
}

// Returns YYYY-MM-DD in ET for a given Date.
export function etDateString(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return fmt.format(date);
}
