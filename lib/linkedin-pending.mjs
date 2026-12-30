// linkedin-pending.mjs - how pendpost finds a LinkedIn post again whose answer got lost. The mark, the
// waiting and the rules for a second try are those of every network (lib/lost-answer.mjs); this is
// LinkedIn's look: it waits until LinkedIn has settled, then reads the page's own posts since then.
//   exactly this post is there      it is taken as published
//   nothing like it                 it is sent
//   anything else                   the owner looks and decides
// The posts of a person cannot be read back with the rights pendpost has.
const SETTLE_MS = 3 * 60 * 1000;
const SKEW_MS = 2 * 60 * 1000;
const PAGE = 100;
const MAX_PAGES = 10;

export const isPage = (author) => String(author).startsWith('urn:li:organization:');

// LinkedIn said no to the question itself: asking again gives the same answer.
const refused = (e) => e?.httpStatus >= 400 && e.httpStatus < 500 && e.httpStatus !== 408;

// The words of a post as a person reads them: LinkedIn returns them with escapes and marks.
export const plainCommentary = (text) => String(text || '')
  .replace(/\{hashtag\|\\?#\|([^}]*)\}/g, '#$1').replace(/@\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();

// What the mark keeps, to know the post again.
export const lookFor = ({ author, text, link, mediaIds }) => ({ author, text: plainCommentary(text), link: link || null, mediaIds: (mediaIds || []).filter(Boolean) });

const mediaOf = (p) => [p.content?.media?.id, ...(p.content?.multiImage?.images || []).map((i) => i.id)].filter(Boolean);

// Is this post of the page the one from the marker? 'yes' | 'maybe' | 'no'
function same(p, m) {
  const ids = mediaOf(p);
  if (m.mediaIds.some((id) => ids.includes(id))) return 'yes';
  const words = plainCommentary(p.commentary);
  const link = p.content?.article?.source || null;
  const alike = m.text ? words === m.text : Boolean(m.link) && link === m.link;
  if (!alike) return !m.text && !m.link && !m.mediaIds.length ? 'maybe' : 'no';
  return m.mediaIds.length || ids.length ? 'maybe' : 'yes';
}

// look(mark) for sendOnce. A throw means: ask again later.
export const lookOnPage = ({ api, token, now = Date.now }) => async (mark) => {
  const at = Date.parse(mark.at || '');
  const sent = mark.ref;
  if (!Number.isFinite(at) || !isPage(sent?.author)) return null;
  if (now() < Date.parse(mark.lost || mark.at) + SETTLE_MS) return { wait: 'LinkedIn gets three minutes to show it' };
  const near = [];
  for (let page = 0; ; page += 1) {
    if (page === MAX_PAGES) return { unsure: 'too many posts since then' };
    let list;
    try {
      const { data } = await api('GET', '/posts', { query: { author: sent.author, q: 'author', count: PAGE, start: page * PAGE, sortBy: 'CREATED' }, token, extraHeaders: { 'X-RestLi-Method': 'FINDER' } });
      list = data.elements;
    } catch (e) {
      if (refused(e)) return { unsure: e };
      throw e;
    }
    if (!Array.isArray(list)) return { unsure: 'the list of posts could not be read' };
    const recent = list.filter((p) => (p.createdAt ?? p.publishedAt ?? Infinity) >= at - SKEW_MS);
    near.push(...recent.map((p) => ({ id: p.id, is: same(p, sent) })).filter((x) => x.is !== 'no'));
    if (list.length < PAGE || !recent.length) break;
  }
  if (!near.length) return { none: true };
  if (near.length === 1 && near[0].is === 'yes' && near[0].id) return { found: near[0].id };
  return { unsure: 'a post like this one is there, but it is not certain that it is this one' };
};
