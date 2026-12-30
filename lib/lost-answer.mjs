// lost-answer.mjs - a network took a post and its answer never arrived: the line dropped, a gateway
// answered for it, the engine died. pendpost then has no id, and a second try could be a second
// post. So every call that puts a post out goes through sendOnce:
//
//   1. a mark is written to the plan BEFORE the call:
//        post.publishSent[idField] = { lane, at, hash, slot, ref, lost, content }
//        ref   what the network can be asked about later (an upload session, a container, a draft)
//        hash, slot, content   the approved version, its time and its words when it was sent
//        lost  the call ended without an answer; missing after a crash
//   2. an answer replaces the mark with the id, in one write
//   3. a clear refusal takes the mark away: nothing went out, the usual retry applies
//   4. a lost answer keeps it. The next try first asks the network (look). Where nothing can be
//      asked there is no next try: the post waits for the owner (publish_unconfirmed).
//
// Facebook has its own mark (fbPublishPending in scripts/meta-social.mjs), and a Radar reply on
// Bluesky a fixed record key.
import fs from 'node:fs';
import { mutatePlan } from './planWrite.mjs';
import { snapshot } from './native-held.mjs';
import { PUBLISH_PENDING_CHECK, PUBLISH_UNCONFIRMED, isUnconfirmedHold } from './publish-hold.mjs';

const NAMES = {
  youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', x: 'X', linkedin: 'LinkedIn', bluesky: 'Bluesky', telegram: 'Telegram', discord: 'Discord',
  reddit: 'Reddit', pinterest: 'Pinterest', tiktok: 'TikTok', mastodon: 'Mastodon', wordpress: 'WordPress', ghost: 'Ghost', nostr: 'Nostr', gbp: 'Google Business Profile',
};
export const networkName = (lane) => NAMES[lane] || lane;

// The connection was never made, so the network cannot have the post. A route that breaks later has
// the same codes (EHOSTUNREACH on a read), so those count only for the connect itself.
const NEVER_LEFT = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|CERT_.*|ERR_TLS_.*|ERR_SSL_WRONG_VERSION_NUMBER|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_.*)$/;
function neverLeft(err) {
  for (let e = err; e; e = e.cause) {
    if (Array.isArray(e.errors) && e.errors.length) return e.errors.every(neverLeft);
    if (NEVER_LEFT.test(String(e.code || '')) || e.syscall === 'connect') return true;
    if (/before secure TLS connection was established/.test(String(e.message || ''))) return true;
    if (e.path && e.syscall) return true; // our own file could not be read
  }
  return false;
}

// Did this failure leave it open whether the post is out? Any status the network answers with a
// reason is a refusal (4xx), and so is 408 ("the request never arrived whole"). A 5xx comes from
// inside the network or from a gateway, after it took the call: also 503, which a proxy answers too
// when the server behind it broke off. Without a status it depends on whether the call ever left.
// Everything else, an answer without an id or one nobody can read, counts as lost: late is better
// than twice.
export function isLost(err) {
  if (err?.refused === true) return false;
  if (err?.lost === true) return true;
  const status = Number(err?.status || err?.httpStatus || (String(err?.message || '').match(/\bHTTP (\d{3})\b/) || [])[1]) || 0;
  if (status >= 500) return true;
  if (status >= 300 || (status && err.fbCode)) return false; // Meta can name its reason in a 200
  return !neverLeft(err);
}

export const refused = (err) => Object.assign(err, { refused: true });
export const lost = (err) => Object.assign(err, { lost: true });

export const pendingSentence = (lane) => `${networkName(lane)} has not confirmed this post yet. pendpost looks there before it tries again, so it never goes out twice.`;
export const unconfirmedSentence = (lane) => `${networkName(lane)} did not confirm whether this post went out, so it may be live. Look there: if the post is there, mark it posted; if not, use Try again.`;
const short = (e) => String(e?.message || e || '').replace(/\s+/g, ' ').trim().slice(0, 110);
function failure(code, sentence, cause) {
  const why = short(cause);
  const err = new Error(`${sentence}${why ? ` (${why})` : ''}`, cause instanceof Error ? { cause } : undefined);
  // The senders read their code from different names.
  return Object.assign(err, { publishCode: code, code, fbCode: code, retriable: code === PUBLISH_PENDING_CHECK });
}
// Mastodon forgets a key after an hour; stop trusting it a little earlier.
export const KEY_MS = 50 * 60_000;
const QUIET_MS = 60_000;
const fresh = (mark) => Date.now() - Date.parse(mark.lost || mark.at) < QUIET_MS;
const pending = (lane, cause) => failure(PUBLISH_PENDING_CHECK, pendingSentence(lane), cause);
const unconfirmed = (lane, cause) => failure(PUBLISH_UNCONFIRMED, unconfirmedSentence(lane), cause);
export { pending as pendingError, unconfirmed as unconfirmedError };

function dropMark(p, field) {
  if (!p.publishSent) return;
  delete p.publishSent[field];
  if (!Object.keys(p.publishSent).length) delete p.publishSent;
}
export function dropMarks(p, lane = null) {
  for (const [field, m] of Object.entries(p.publishSent || {})) if (!lane || m?.lane === lane) dropMark(p, field);
}

const change = (abs, postId, fn) => mutatePlan(abs, (plan) => {
  const p = (plan.posts || []).find((x) => x.id === postId);
  if (p) fn(p);
  return p || null;
});
const onDisk = (abs, postId) => (JSON.parse(fs.readFileSync(abs, 'utf8')).posts || []).find((p) => p.id === postId) || null;
export const sameVersion = (mark, post) => (mark.hash || null) === (post.approvedContentHash || null);
export const sameSlot = (mark, post) => Date.parse(mark.slot || '') === Date.parse(post.scheduledAt || '');

// The network has it after all. What it holds may be an older version, or have an older time: then
// lib/native-settle.mjs has to know, or the old one goes out.
function adopt(p, field, mark, id, held) {
  p[field] = String(id);
  dropMark(p, field);
  if (isUnconfirmedHold(p.publishHold) && p.publishHold.lane === mark.lane) delete p.publishHold;
  if (!held || (sameVersion(mark, p) && sameSlot(mark, p))) return;
  p.nativeHeld = { ...(p.nativeHeld || {}), [mark.lane]: { id: String(id), hash: mark.hash || null, content: mark.content || null, ...(sameSlot(mark, p) ? {} : { state: 'sending' }) } };
}

// Put one post out once.
//   look(mark, post)   what became of an earlier try: { found: result } it is out or held there,
//                      { none: true } it is not, { again: ref } finish that same one, { wait: why }
//                      nobody can say yet, { unsure: why } or null: nobody can say at all.
//                      A throw is a wait.
//   send(arm, again)   arm(ref) right before the call that puts it out; returns the answer
//   idOf(answer)       its id
//   held               the network keeps the post until its time (YouTube)
//   keep               after a refusal, remember what stands there (a draft), so the next try
//                      uses it instead of leaving another one behind
export async function sendOnce({ abs, post, lane, idField, look = null, send, idOf = (r) => r, held = false, keep = false }) {
  const mark = onDisk(abs, post.id)?.publishSent?.[idField] || null;
  let again = null;
  if (mark) {
    let seen = null;
    if (look) { try { seen = await look(mark, post); } catch (err) { throw pending(lane, err); } }
    if (!seen || seen.unsure) throw unconfirmed(lane, seen?.unsure);
    if (seen.wait) throw pending(lane, seen.wait);
    if (seen.found) {
      const id = idOf(seen.found);
      const p = await change(abs, post.id, (x) => adopt(x, idField, mark, id, held));
      if (p?.nativeHeld) post.nativeHeld = p.nativeHeld;
      post[idField] = String(id);
      console.log(`[ok] ${post.id}: ${networkName(lane)} has this post already (${id}) although its answer was lost: recorded, not sent again.`);
      return seen.found;
    }
    again = seen.again || null;
    if (!again && fresh(mark)) throw pending(lane, 'the call was cut off a moment ago');
    if (!again) await change(abs, post.id, (x) => dropMark(x, idField));
  }
  let armed = Boolean(again);
  const arm = async (ref = null) => {
    const row = { lane, at: (again && mark.at) || new Date().toISOString(), hash: post.approvedContentHash || null, slot: post.scheduledAt || null, ...(ref === null ? {} : { ref }), ...(held ? { content: snapshot(post) } : {}) };
    // No mark, no call: without it nobody would see a crash. And an engine can outlive the app that
    // started it: what somebody else sent or the owner changed since this one read the plan counts.
    let why = 'the post is no longer in the plan';
    await change(abs, post.id, (x) => {
      const there = x.publishSent?.[idField];
      const mine = !there || there.refused || (again && there.at === mark.at);
      why = x[idField] || !mine ? 'another run is sending it'
        : post.approval === 'approved' && (x.approval !== 'approved' || x.editedSinceApproval === true
          || (x.approvedContentHash || null) !== (post.approvedContentHash || null) || x.scheduledAt !== post.scheduledAt) ? 'the post changed meanwhile' : null;
      if (!why) x.publishSent = { ...(x.publishSent || {}), [idField]: row };
    });
    if (why) throw Object.assign(failure(PUBLISH_PENDING_CHECK, 'Not sent this time.', why), { refused: true, stoppedHere: true });
    armed = true;
  };
  let answer;
  let id;
  try {
    answer = await send(arm, again);
    id = idOf(answer);
    if (!id) throw new Error(`the answer had no id: ${JSON.stringify(answer ?? null).slice(0, 80)}`);
  } catch (err) {
    if (!armed || err.stoppedHere) throw err;
    if (!isLost(err)) {
      await change(abs, post.id, (x) => {
        // A no to the SECOND try can mean "I have it already": the mark stays, and is asked about.
        if (again) return;
        if (keep && x.publishSent?.[idField]) x.publishSent[idField].refused = new Date().toISOString();
        else dropMark(x, idField);
      });
      throw err;
    }
    await change(abs, post.id, (x) => { if (x.publishSent?.[idField]) x.publishSent[idField].lost = new Date().toISOString(); });
    throw look ? pending(lane, err) : unconfirmed(lane, err);
  }
  await change(abs, post.id, (x) => { x[idField] = String(id); dropMark(x, idField); });
  return answer;
}

// A network that offers no key and shows nothing to ask about: one call, and the owner looks.
export const sendBlind = ({ call, ...rest }) => sendOnce({ ...rest, send: async (arm) => { await arm(); return call(); } });

// WordPress and Ghost: first a draft nobody sees, then the one call that publishes it (or gives it
// its time). Whatever answer is lost, there is one object with a known id: it is published or it is
// not, and publishing it again is the same publish.
//   read(id)       { id, state: 'draft' | 'held' | 'live' | 'gone' }
//   create()       makes the draft; flip(draft) publishes it, with everything again when draft.stale
//   draftOnly      the draft itself is what the owner wants (publishAsDraft)
export const lookAtDraft = (read, { immediate = false } = {}) => async (mark, post, { taking = false } = {}) => {
  if (mark.ref === undefined || mark.ref === null) return null;
  const seen = await read(mark.ref);
  if (seen.state === 'gone') return null;
  if (seen.state === 'live' || (seen.state === 'held' && (taking || !immediate))) return { found: seen };
  return { again: { ...seen, stale: !sameVersion(mark, post) } };
};
export const sendViaDraft = ({ immediate, draftOnly = false, read, create, flip, ...rest }) => sendOnce({
  ...rest,
  keep: !draftOnly,
  held: !immediate,
  idOf: (r) => r?.id,
  look: lookAtDraft(read, { immediate }),
  send: async (arm, again) => {
    if (draftOnly) { await arm(); return create(); }
    const draft = again || await create();
    if (!draft?.id) throw new Error('draft create returned no post id');
    await arm(String(draft.id));
    return { ...draft, ...(await flip(draft)) };
  },
});

// Only look, never send: for a post that is not approved any more, parked or being deleted. Writes
// what it finds and returns 'found' | 'none' | 'wait' | 'unsure' with a reason.
export async function lookOnly({ abs, post, lane, idField, look, idOf = (r) => r, held = false }) {
  const mark = onDisk(abs, post.id)?.publishSent?.[idField];
  if (!mark) return { state: 'none' };
  let seen;
  try { seen = await look(mark, post, { taking: true }); } catch (err) { return { state: 'wait', why: short(err) }; }
  if (!seen || seen.unsure) return { state: 'unsure' };
  if (seen.wait) return { state: 'wait', why: short(seen.wait) };
  // A call that was cut off a moment ago may still arrive there: too early to say it did not.
  if (!seen.found && fresh(mark)) return { state: 'wait', why: 'the call was cut off a moment ago' };
  const id = seen.found ? idOf(seen.found) : null;
  await change(abs, post.id, (p) => {
    if (!id) { dropMark(p, idField); return; }
    adopt(p, idField, mark, id, held);
    if (p.status !== 'posted') p.status = 'scheduled';
  });
  return id ? { state: 'found', id: String(id) } : { state: 'none' };
}

// lib/radar.mjs radarHttp answers { ok, status, json, error } and never throws. Turn that into the
// answer or the error sendOnce understands; the error keeps the answer for the engine's own codes.
export function radarAnswer(r, { refusal = false } = {}) {
  if (r.ok && !refusal) return r;
  const err = Object.assign(new Error(r.status ? `HTTP ${r.status}` : String(r.error || 'no answer')), { status: r.status || undefined, answer: r });
  if (r.cause) err.cause = r.cause;
  throw refusal ? refused(err) : err;
}
