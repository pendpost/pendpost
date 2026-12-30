// Free slots, clashes and the calendar file (lib/planner-faces.mjs on the server).
import { useQuery } from '@tanstack/react-query';
import { getJson, postJson } from './api.js';
import { localDayKey } from './format.js';

const slotQuery = ({ campaign, postId, platforms, after, date, days, strict, clientId }) => {
  const q = new URLSearchParams();
  if (campaign) q.set('campaign', campaign);
  if (campaign && postId) q.set('postId', postId);
  if (platforms) q.set('platforms', platforms.join(','));
  if (after) q.set('after', after);
  if (date) { q.set('date', date); q.set('days', String(days || 1)); }
  if (strict) q.set('strict', '1');
  if (clientId) q.set('clientId', clientId);
  return q.toString();
};
// { at, source, slots?: [{ at, taken }] }: the next free slot of a post (or of a draft that only
// has networks yet), and with `date` the posting times from that day on.
export const getNextSlot = (params) => getJson(`/api/slots?${slotQuery(params)}`);
export function useNextSlot(params, { enabled = true, refetchInterval = false } = {}) {
  return useQuery({
    queryKey: ['slots', slotQuery(params || {})],
    queryFn: () => getNextSlot(params),
    enabled: enabled && Boolean(params),
    staleTime: 5_000,
    refetchInterval,
    retry: false,
  });
}
const LEAD_MS = 15 * 60_000;
const QUARTER_MS = 15 * 60_000;
// The time for a day of the calendar when no posting time is free there: nine in the morning, or
// on a day that has got further, the next quarter of an hour. Null when the day has no time left.
export function plainTimeOn(day, now = Date.now()) {
  const nine = new Date(day);
  nine.setHours(9, 0, 0, 0);
  const at = new Date(Math.max(nine.getTime(), Math.ceil((now + LEAD_MS) / QUARTER_MS) * QUARTER_MS));
  return localDayKey(at) === localDayKey(day) ? at.toISOString() : null;
}
// The first posting time on that day that no post of the project holds. The form never waits long
// for it: no answer in time, or none free on that day, and the plain time stands there.
export async function firstFreeOn(day, { campaign = null, waitMs = 1500 } = {}) {
  const date = localDayKey(day);
  const late = new Promise((resolve) => { setTimeout(resolve, waitMs, null); });
  const answer = await Promise.race([getNextSlot({ campaign, date, days: 1 }).catch(() => null), late]);
  const free = (answer?.slots || []).find((s) => !s.taken && Date.parse(s.at) >= Date.now() + LEAD_MS && localDayKey(new Date(s.at)) === date);
  return free?.at || plainTimeOn(day);
}
// Where these posts would go; nothing is written. mode: 'next' | 'days' | 'date'.
export const getMoveTargets = (body) => postJson('/api/slots/moves', body);
export const keepBoth = (post, other) => postJson('/api/slots/keep', { campaign: post.campaign, postId: post.id, other, actor: 'owner', clientId: post.clientId });
export function usePlanCalendar(drafts, enabled) {
  return useQuery({ queryKey: ['calendar', drafts], queryFn: () => getJson(`/api/calendar?drafts=${drafts ? 1 : 0}`), enabled, retry: false });
}
export const calendarFileUrl = ({ drafts, lang, clientId }) => `/api/calendar.ics?drafts=${drafts ? 1 : 0}&lang=${encodeURIComponent(lang)}${clientId ? `&clientId=${encodeURIComponent(clientId)}` : ''}`;
