// The drafts an agent brought in from a table (docs/ux/s3-bulk-frame.md, T-22): which posts wait to be
// looked at together, and what one change in the shared detail (PostFields) writes into such a post.
import { OVERRIDE_FIELD, dayKey } from './format.js';

const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
const FIELD_OF = { ...OVERRIDE_FIELD, youtube: 'description' };

export const agentDrafts = (posts) => (posts || []).filter((p) => p.importId && p.createdBy && p.createdBy !== 'owner'
  && (p.approval || 'draft') === 'draft' && p.derivedState !== 'posted' && p.executionMode !== 'parked')
  .sort((a, b) => (Date.parse(a.scheduledAt) || 0) - (Date.parse(b.scheduledAt) || 0) || String(a.id).localeCompare(String(b.id)));

export const draftKey = (p) => `${p.campaign}/${p.id}`;
export const passed = (p, now = Date.now()) => Boolean(p.scheduledAt) && Date.parse(p.scheduledAt) <= now;

// The post as PostFields reads it.
export function fieldsOf(p) {
  const own = {};
  for (const n of p.platforms) { const v = FIELD_OF[n] && p[FIELD_OF[n]]; if (v) own[n] = v; }
  const items = (p.media?.items || []).map((x) => ({ name: x.file, file: x.file, missing: x.exists === false }));
  const one = p.media?.file ? [{ name: p.media.file, file: p.media.file, missing: p.media.exists === false }] : [];
  return { networks: p.platforms, type: p.type, own, pictures: items.length ? items : one };
}

// One change of the detail as the fields of plan_update_post. null clears a field.
export function patchOf(p, { networks, at, text, own, picture, firstComment }) {
  const f = {};
  if (networks) f.platforms = networks;
  if (at) f.scheduledAt = at;
  if (text !== undefined) f.caption = text;
  for (const [n, v] of Object.entries(own || {})) if (FIELD_OF[n]) f[FIELD_OF[n]] = v || null;
  if (firstComment !== undefined) f.firstComment = firstComment || null;
  if (picture !== undefined) {
    f.path = picture ? `data/media/${picture}` : null;
    if (p.media?.items?.length || p.mediaItems?.length) f.mediaItems = null;
    if (p.type !== 'story') {
      const reel = (networks || p.platforms).some((n) => ['instagram', 'facebook', 'tiktok'].includes(n));
      f.type = !picture ? 'text' : !VIDEO.test(picture) ? 'image' : reel ? 'reel' : 'video';
    }
  }
  return f;
}
// Did somebody else change exactly what this change writes? Then their words stay.
export function sameBefore(was, now, patch) {
  const pick = (p) => { const x = fieldsOf(p); return JSON.stringify([patch.networks && x.networks, patch.at && p.scheduledAt, patch.text !== undefined && p.caption, patch.own && Object.keys(patch.own).map((n) => x.own[n] || null), patch.picture !== undefined && x.pictures.map((y) => y.file), patch.firstComment !== undefined && (p.firstComment || '')]); };
  return pick(was) === pick(now);
}
export function draftDays(posts) {
  const out = [];
  for (const p of posts) {
    const key = p.scheduledAt ? dayKey(p.scheduledAt) : '';
    if (!out.length || out.at(-1).key !== key) out.push({ key, at: p.scheduledAt, rows: [] });
    out.at(-1).rows.push(p);
  }
  return out;
}
