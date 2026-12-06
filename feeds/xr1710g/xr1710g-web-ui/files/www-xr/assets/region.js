import { t } from './i18n.js';

// Supported countries/regions. The choice also sets the Wi-Fi regulatory domain.
export const COUNTRIES = [
  ['US', 'form.countryUS'],
  ['CA', 'form.countryCA'],
  ['GB', 'form.countryGB'],
  ['DE', 'form.countryDE'],
  ['FR', 'form.countryFR'],
  ['JP', 'form.countryJP'],
  ['TW', 'form.countryTW'],
  ['AU', 'form.countryAU']
];

// Time zones per country (same list as api-time.uc). The United States lists every
// US zone; the other regions their main zone. UTC is always offered as a fallback.
export const REGION_ZONES = {
  US: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
    'America/Anchorage', 'America/Adak', 'Pacific/Honolulu', 'America/Puerto_Rico', 'Pacific/Guam', 'Pacific/Pago_Pago'],
  CA: ['America/Toronto'],
  GB: ['Europe/London'],
  DE: ['Europe/Berlin'],
  FR: ['Europe/Paris'],
  JP: ['Asia/Tokyo'],
  TW: ['Asia/Taipei'],
  AU: ['Australia/Sydney']
};

export const DEFAULT_ZONE = {
  US: 'America/Los_Angeles', CA: 'America/Toronto', GB: 'Europe/London', DE: 'Europe/Berlin',
  FR: 'Europe/Paris', JP: 'Asia/Tokyo', TW: 'Asia/Taipei', AU: 'Australia/Sydney'
};

export function validCountry(code) {
  return COUNTRIES.some(([c]) => c === code) ? code : 'US';
}

export function countryLabel(code) {
  const entry = COUNTRIES.find(([c]) => c === code);
  return entry ? t(entry[1]) : String(code || '--');
}

const KNOWN = new Set([...Object.values(REGION_ZONES).flat(), 'UTC']);

// Zones shown for a country. A zone saved by an older firmware that belongs to no
// supported region (e.g. Asia/Shanghai) stays visible until it is changed.
export function zonesFor(country, saved = '') {
  const list = [...(REGION_ZONES[country] || []), 'UTC'];
  if (saved && !KNOWN.has(saved)) list.push(saved);
  return list;
}

// The zone to preselect: keep the saved one when it belongs to the country (or is UTC).
export function zoneFor(country, saved = '') {
  return saved && (saved === 'UTC' || (REGION_ZONES[country] || []).includes(saved)) ? saved : (DEFAULT_ZONE[country] || 'UTC');
}

export function zoneLabel(zone, saved = '') {
  const key = 'form.tz_' + String(zone).replace(/[^A-Za-z]/g, '');
  const name = t(key);
  const text = name.startsWith('form.') ? zone : `${name} (${zone})`;
  return zone === saved && !KNOWN.has(zone) ? t('form.savedZone', text) : text;
}

// <select> options for a country's zones.
export function fillZoneSelect(select, country, saved, el) {
  const zones = zonesFor(country, saved);
  select.replaceChildren(...zones.map(z => el('option', { value: z, text: zoneLabel(z, saved) })));
}
