// numbers-read.mjs - the one door of GET /api/insights and read_insights: the stored metrics of every
// post, how a period went, or how one post grew. The page gets every row and the bars of its charts,
// an agent the newest posts, because a year of them would fill its memory.
import { errorBody } from './util.mjs';
import { getInsights } from './insights.mjs';
import { courseOf, numbersFor } from './numbers.mjs';

const yes = (v) => v === true || v === '1' || v === 'true';

export function readInsights({ period, from, to, all, narrow, course, postsLimit } = {}, { rows = false } = {}) {
  if (course !== undefined) return typeof course === 'string' ? courseOf(course) : errorBody('invalid_input', 'course must be <campaign>/<post>/<platform>');
  if (period === undefined && from === undefined && to === undefined && !yes(all)) return getInsights();
  const n = numbersFor({ period: period ?? null, from: from ?? null, to: to ?? null, all: yes(all), narrow: yes(narrow) });
  if (!n.ok || rows) return n;
  const limit = Number.isFinite(postsLimit) ? Math.max(0, Math.min(200, Math.floor(postsLimit))) : 20;
  const { older, periods, ...rest } = n;
  return { ...rest, networks: n.networks.map(({ over, brought, ...x }) => x), postsTotal: n.posts.length, posts: n.posts.slice(0, limit) };
}
