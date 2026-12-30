import { describe, expect, it } from 'vitest';
import * as caption from '../../../../lib/caption.mjs';
import * as engine from '../../../../lib/bluesky-post.mjs';
import { BLUESKY_MAX, BLUESKY_MAX_PICTURES, blueskyCardLink, blueskyLength } from '../bluesky-text.js';
import { formatsForPlatform, PLATFORMS, visiblePlatforms } from '../format.js';

const TEXTS = ['', '  Hello  ', 'ok 👍🏽', '👨‍👩‍👧‍👦🇨🇭', 'Grüezi, wie gaht\'s?', 'See https://a.example/x_(y)).', 'a (https://b.example/z) c', 'https://', 'http://a.example/?q=1&b=2, and https://c.example', 'no link here.com'];

describe('the app counts and links like the engine', () => {
  it('length', () => { for (const s of TEXTS) expect(blueskyLength(s), s).toBe(caption.blueskyLength(s)); });
  it('the link that gets the card', () => {
    for (const s of TEXTS) for (const type of ['text', 'image']) for (const bskyCard of [undefined, false]) for (const link of [undefined, 'https://field.example/p']) {
      const post = { type, caption: s, bskyCard, link, platforms: ['bluesky'] };
      expect(blueskyCardLink(post), JSON.stringify(post)).toBe(engine.blueskyCardLink(post));
    }
  });
  it('limits and formats', () => {
    expect(BLUESKY_MAX).toBe(caption.CAPTION_LIMITS.bluesky);
    expect(BLUESKY_MAX_PICTURES).toBe(engine.BLUESKY_MAX_PICTURES);
    expect([...formatsForPlatform('bluesky')].sort()).toEqual([...engine.BLUESKY_TYPES].sort());
  });
  it('is a platform only where the beta is on', () => {
    const accounts = { bluesky: { authenticated: true } };
    expect(PLATFORMS).toContain('bluesky');
    expect(visiblePlatforms(accounts, {})).toEqual([]);
    expect(visiblePlatforms(accounts, { beta: { blueskyPosts: true } })).toEqual(['bluesky']);
  });
});
