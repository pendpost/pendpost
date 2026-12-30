// The field for link tracking on Projects (posting.utm). The owner types where the visitors come from
// in one word; the full form of a web analytics tool works too. lib/utm.js puts it on the links.
import { tagUrl, utmQuery } from './utm.js';

const FULL = /^[?&]?\s*utm_[a-z0-9_]+=[^&]+(&\s*utm_[a-z0-9_]+=[^&]+)*&?$/i;

// What to store for what was typed: '' switches it off, null means it is no tracking text.
export function trackingFrom(typed) {
  const text = String(typed || '').trim();
  if (!text) return '';
  if (/=/.test(text)) return FULL.test(text) && utmQuery(text) ? text : null;
  return /^[^\s&?#/=]{1,100}$/.test(text) && utmQuery(`utm_source=${text}`) ? `utm_source=${text}` : null;
}

// What the field shows for what is stored: the one word again, or the full form.
export function trackingShown(stored) {
  const one = /^utm_source=([^&=%+]+)$/i.exec(String(stored || '').trim());
  return one ? one[1] : String(stored || '');
}

// One finished link: the project's own page when it takes tracking, else an example.
export function trackingLink(stored, own = '') {
  const tagged = own ? tagUrl(own, stored) : '';
  return tagged && tagged !== own ? tagged : tagUrl('https://www.example.com', stored);
}
