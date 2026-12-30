// lib/planner-faces.mjs - what the Studio (REST) and agents (MCP) ask the slot rules: the next free
// slot, the posting times of a day, where many posts would go, "Keep both", and the calendar.
import { errorBody } from './util.mjs';
import { boundClientId } from './context.mjs';
import { readRegistry } from './multi-client.mjs';
import { getPosting } from './config.mjs';
import { isLoopbackHost } from './flags.mjs';
import { makeT } from './i18n.mjs';
import { planMoves, slotKey, SLOT_HORIZON_DAYS } from './slots.mjs';
import { slotCampaigns, slotSettings, projectBook, keepClash } from './slot-store.mjs';
import { suggestionFor } from './posting-times.mjs';
import { calendarEntries, buildCalendar } from './ics.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (message) => errorBody('invalid_input', message);
const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isDay = (v) => { try { return isDate(v); } catch { return false; } };
const MAX_SLOT_DAYS = 42; // six weeks, one page of a month view

// The next free slot, and with `date` the posting times from that day on. For an existing post
// (`postId`) its own networks count and its own time is not in its way.
export function nextSlot({ campaign = null, postId = null, platforms = null, after = null, date = null, days = 1, strict = false } = {}) {
  if (campaign !== null && typeof campaign !== 'string') return bad('campaign must be a campaign id');
  if (platforms !== null && !(Array.isArray(platforms) && platforms.every((p) => typeof p === 'string'))) return bad('platforms must be a list of networks');
  if (after !== null && !Number.isFinite(Date.parse(after))) return bad('after must be an ISO-8601 datetime');
  if (date !== null && !isDay(date)) return bad('date must be a day as YYYY-MM-DD');
  if (!Number.isInteger(days) || days < 1 || days > MAX_SLOT_DAYS) return bad(`days must be a whole number from 1 to ${MAX_SLOT_DAYS}`);
  const book = projectBook();
  let lanes = platforms || [];
  let exclude = new Set();
  if (campaign !== null) {
    const camps = slotCampaigns();
    const camp = camps.find((c) => c.id === campaign);
    if (!camp) return errorBody('unknown_campaign', `unknown campaign: ${campaign} (there is: ${camps.filter((c) => c.active !== false).map((c) => c.id).join(', ') || 'none yet'})`);
    if (postId !== null) {
      const post = camp.posts.find((p) => p?.id === postId);
      // A post that is being written has no row yet, and is in nobody's way.
      if (!post && !platforms) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
      lanes = platforms || post.platforms || [];
      exclude = new Set([slotKey(campaign, postId), ...book.threadOf(slotKey(campaign, postId))]);
    }
  }
  const timeZone = book.zoneOf(campaign);
  const slot = book.next({ campaign, platforms: lanes, exclude, after: after === null ? null : Date.parse(after) });
  const fixed = Boolean(slotSettings().fixed);
  const offer = fixed ? book.offerOf(campaign, lanes) : book.timesOf(campaign);
  const none = offer.empty === true; // every one of its networks has lost its last fixed time
  const out = { ok: true, at: slot?.at || null, source: slot?.source || offer.source, timeZone, ...(slot ? {} : { reason: none ? 'these networks have no posting time: add one, or let them go by the posts again' : `no free slot in the next ${SLOT_HORIZON_DAYS} days` }) };
  if (fixed) Object.assign(out, slot ? { networks: slot.networks, ...(slot.full ? { full: true } : {}) } : { networks: [], ...(none ? { noTimes: true } : { full: true }) });
  if (after === null) {
    const suggestion = suggestionFor({ book, campaigns: slotCampaigns(), campaign, platforms: lanes, exclude, slot: slot?.at || null });
    if (suggestion) out.suggestion = suggestion;
  }
  // Asked for a slot after a time, the answer also says who shares that time: the composer warns
  // before its post exists.
  if (after !== null && Date.parse(after) > Date.now() && lanes.length && (getPosting().planner || {}).warnClash !== false) {
    out.clash = book.holders(lanes, Date.parse(after), exclude)
      .map((e) => ({ campaign: e.campaign, postId: e.postId, title: e.label, approval: e.approval, platforms: e.lanes.filter((l) => lanes.includes(l)) }));
  }
  if (date === null) return out;
  const [y, m, d] = date.split('-').map(Number);
  return { ...out, slots: book.slotsOf({ date: { y, m, d }, days, campaign, platforms: lanes, exclude, strict: strict === true }) };
}

export const MOVE_LIMIT = 500;

// Where these posts would go. Nothing is written: the caller moves them with reschedule or
// plan_bulk_write.
export function moveTargets({ posts, mode = 'next', days = 0, date = null, forward = false } = {}) {
  if (!Array.isArray(posts) || !posts.length || posts.length > MOVE_LIMIT || !posts.every((p) => p && typeof p.campaign === 'string' && typeof p.postId === 'string')) {
    return bad(`posts must be a list of 1 to ${MOVE_LIMIT} { campaign, postId }`);
  }
  if (!['next', 'days', 'date'].includes(mode)) return bad("mode must be 'next', 'days' or 'date'");
  if (mode === 'days' && !(Number.isInteger(days) && days !== 0 && Math.abs(days) <= 365)) return bad('days must be a whole number from -365 to 365, not 0');
  if (mode === 'date' && !isDay(date)) return bad('date must be a day as YYYY-MM-DD');
  const campaigns = slotCampaigns();
  const { moves, skipped } = planMoves(campaigns, posts, { mode, days, date, forward: forward === true, ...slotSettings() });
  const now = new Map(campaigns.flatMap((c) => c.posts.map((p) => [slotKey(c.id, p.id), p.scheduledAt || null])));
  // `from` is where each post stands today, so the caller can undo.
  return { ok: true, moves: moves.map((m) => ({ ...m, from: now.get(slotKey(m.campaign, m.postId)) ?? null })), skipped, spread: moves.filter((m) => m.spread).length };
}

// "Keep both": these two posts may share their minute. Ends by itself when one of them moves.
export function keepBoth({ campaign, postId, other, actor } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return bad('actor is required (who is doing this - e.g. "owner", "agent:claude")');
  const book = projectBook();
  const [a, b] = [slotKey(campaign, postId), slotKey(other?.campaign, other?.postId)];
  const entry = book.entry(a);
  if (!entry || !book.clashesOf(a).some((c) => slotKey(c.campaign, c.postId) === b)) return bad('these two posts do not share a time and a network, so there is nothing to keep');
  keepClash(a, b, entry.ms);
  return { ok: true, kept: [a, b] };
}

// Only this Mac: with a public address or the sign-in on, a calendar app could not read it (it
// cannot send the token) or anybody could. The file is always there.
export const calendarAddressOn = () => isLoopbackHost();

function calendarParts({ drafts = null, lang = null } = {}) {
  const posting = getPosting();
  const planner = posting.planner || {};
  const projectId = boundClientId();
  const entry = (readRegistry()?.clients || []).find((c) => c?.id === projectId);
  const name = entry?.displayName || projectId;
  const entries = calendarEntries(slotCampaigns(), { drafts: drafts ?? planner.calendarDrafts !== false });
  return { entries, projectId, name, body: () => buildCalendar(entries, { name: `pendpost: ${name}`, projectId, full: planner.calendarEntry === 'full', t: makeT(lang || posting.locale) }) };
}

export const calendarText = (opts) => calendarParts(opts).body();

export function planCalendar({ drafts = null, file = false, lang = null } = {}) {
  const { entries, projectId, name, body } = calendarParts({ drafts: typeof drafts === 'boolean' ? drafts : null, lang });
  const now = Date.now();
  const upcoming = entries.filter((e) => e.ms > now);
  const port = Number(process.env.PENDPOST_PORT || 8090);
  return {
    ok: true,
    project: { id: projectId, name },
    address: calendarAddressOn() ? `http://127.0.0.1:${port}/api/calendar.ics?clientId=${encodeURIComponent(projectId)}` : null,
    ...(calendarAddressOn() ? {} : { reason: 'the address works only on the computer pendpost runs on, and this one is reachable from outside: use the file' }),
    posts: upcoming.length,
    drafts: upcoming.filter((e) => e.state === 'draft').length,
    ...(file === true ? { file: body() } : {}),
  };
}

