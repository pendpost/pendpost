// ig-publish.mjs - put one Instagram container out, once (lib/lost-answer.mjs).
//
// media_publish is the only call that makes something public. The container it names is written
// down first, and Instagram says of a container whether it was published:
// https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container.md
import { sameVersion, sendOnce } from './lost-answer.mjs';

const SETTLE_MS = 3 * 60_000; // a call whose answer was lost may still be running
const LIST_MS = 15 * 60_000; // how long a fresh post may be missing from the account's own list
const age = (mark) => Date.now() - Date.parse(mark.at);

const lookAtContainer = ({ graph, igUserId, token, story }) => async (mark, post) => {
  if (!mark.ref) return null;
  const { id, caption } = mark.ref;
  let status;
  try { status = (await graph('GET', `/${id}`, { fields: 'status_code', access_token: token })).status_code; } catch (err) {
    // A container lives for a day; Graph answers 100 for an object that is not there.
    if (err.fbCode === 100) return null;
    throw err;
  }
  if (status === 'PUBLISHED') {
    // It is out. The container does not name the post, so the account's own list has to: the one
    // post made since the call, with exactly these words. Anything less clear is the owner's look.
    const list = (await graph('GET', `/${igUserId}/${story ? 'stories' : 'media'}`, { fields: 'id,caption,timestamp', limit: '25', access_token: token })).data || [];
    const since = Date.parse(mark.at) - 60_000;
    const mine = list.filter((m) => Date.parse(m.timestamp) >= since && (story ? Date.parse(m.timestamp) <= since + 10 * 60_000 : String(m.caption || '').trim() === String(caption || '').trim()));
    if (mine.length === 1) return { found: mine[0] };
    return !mine.length && age(mark) < LIST_MS ? { wait: 'Instagram published it but does not list it yet' } : null;
  }
  if (status === 'FINISHED') {
    // Not published (yet). The same container again is the same post.
    if (sameVersion(mark, post)) return { again: mark.ref };
    return age(mark) > SETTLE_MS ? { none: true } : { wait: 'the earlier call may still be running' };
  }
  if (status === 'ERROR' || status === 'EXPIRED') return { none: true };
  return { wait: `Instagram says ${status || 'nothing'}` };
};

// make() uploads and returns a container that is ready; it runs only when there is none yet.
export const publishContainer = ({ abs, post, idField, graph, igUserId, token, story = false, caption = '', make }) => sendOnce({
  abs, post, lane: 'instagram', idField, idOf: (m) => m?.id,
  look: lookAtContainer({ graph, igUserId, token, story }),
  send: async (arm, again) => {
    const ref = again || { id: await make(), caption };
    await arm(ref);
    return graph('POST', `/${igUserId}/media_publish`, { creation_id: ref.id, access_token: token });
  },
});
