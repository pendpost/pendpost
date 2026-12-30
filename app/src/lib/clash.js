// Two posts at the same minute on the same network (lib/slots.mjs clashesOf). The plan read puts
// `clash` on each such post, a write answers `clashes` for the posts it touched.
import { prettyCampaign } from './format.js';
import { laneLabel } from './failureCopy.js';

export function clashText(clash, post, t) {
  const lanes = (clash.platforms || []).map(laneLabel).join(', ');
  return t(clash.campaign === post.campaign ? 'cal.clash' : 'cal.clashIn', { lanes, title: clash.title, campaign: prettyCampaign(clash.campaign) });
}

// The first clash in words, with the count of the others ("+2").
export function clashSummary(list, post, t) {
  if (!list?.length) return null;
  return `${clashText(list[0], post, t)}${list.length > 1 ? ` +${list.length - 1}` : ''}`;
}

// What a write said about one post: its clashes, or [].
export const clashesFor = (result, postId) => (result?.clashes || []).find((c) => c.postId === postId)?.clash || [];
