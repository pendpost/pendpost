// follower-count.mjs - the `followers` verb of the engines: how many people follow the connected
// account right now, one row per account (docs/ux/s3-reports-frame.md). Takes no --plan and changes
// nothing at the network. A count that did not come is a row that says why, never a 0.
//   { postId: null, platform, action: 'followers', ok: true, scope: 'account', account, count, rounded? }
// `account` is a fingerprint: enough to see that another account was connected, and no name in a file.
import crypto from 'node:crypto';
import { describeFetchFailure } from './util.mjs';

export const accountMark = (platform, id) => crypto.createHash('sha256').update(`${platform}:${id}`).digest('hex').slice(0, 12);

// The network answered that this login may not see the number (Meta says so with codes 10 and 200).
const noRight = (err) => err?.fbCode === 10 || err?.fbCode === 200 || err?.status === 403 || /\bHTTP 403\b/.test(String(err?.message || ''));

// `list`: [{ platform, id, scope?, count: async () => number | { count, id?, rounded?, why? } }]. Without
// an id the account is not connected, and nothing is asked.
export async function readCounts(run, list) {
  for (const { platform, id, scope, count } of list) {
    const row = (o) => run.results.push({ postId: null, platform, action: 'followers', scope: 'account', ...o });
    if (!id) { row({ ok: false, errorCode: 'not_configured', errorMessage: `${platform} is not configured` }); continue; }
    try {
      const got = await count(); const o = got && typeof got === 'object' ? got : { count: got };
      if (o.why) row({ ok: false, errorCode: o.why, errorMessage: o.why });
      else if (Number.isInteger(o.count) && o.count >= 0) row({ ok: true, account: accountMark(platform, o.id ?? id), count: o.count, ...(o.rounded ? { rounded: true } : {}) });
      else row({ ok: false, errorCode: 'not_given', errorMessage: `${platform} gave no number of followers` });
    } catch (err) {
      row({ ok: false, ...(noRight(err) ? { error: 'needs_scope', needs: scope || null } : { errorCode: 'engine_failure' }), errorMessage: describeFetchFailure(err).slice(0, 300) });
    }
  }
}
