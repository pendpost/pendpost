// lib/post-title.mjs - the title a network shows when the owner gave none. Never the name of
// this tool: a client's film must not read "pendpost". The first line of the text says what the
// post is about; the caller names what stands there when there is no text either.
export const POST_TITLE_MAX = 100;

export function postTitle(post, caption = '', fallback = 'Video') {
  const own = String(post?.title || '').trim();
  if (own) return own;
  // YouTube refuses < and > in a title, and nobody misses them elsewhere.
  const line = String(caption || '').split('\n').map((l) => l.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
  if (!line) return fallback;
  if (line.length <= POST_TITLE_MAX) return line;
  // Cut between two words, and never through the middle of an emoji.
  const cut = [...line.slice(0, POST_TITLE_MAX - 1)].filter((c) => !/^[\ud800-\udfff]$/.test(c)).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > POST_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
