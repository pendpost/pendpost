// network-betas.mjs - the three features for LinkedIn, Instagram and Bluesky that are still being
// tried out (docs/ux/s3-networks-frame.md). Each has its own switch under posting.beta
// (lib/config.mjs betaOn). Off means: nothing new is made with it. A post that was approved with
// it while it was on still goes out as approved, and everything it holds stays in the plan.
import { betaOn } from './config.mjs';
import { allPostPlatforms } from './drivers/interface.mjs';

// Bluesky also carries the answers from Radar. Those are older, have no switch and are never meant here.
export const isBlueskyPost = (post) => Array.isArray(post?.platforms) && post.platforms.includes('bluesky') && !post.radarReplyTo;

// The networks a post can go to in this project.
export const postPlatforms = () => [...new Set([...allPostPlatforms(), ...(betaOn('blueskyPosts') ? ['bluesky'] : [])])];

// What a post uses. PURE, on a raw post or a read-model post.
export function usedBetas(post) {
  const lanes = Array.isArray(post?.platforms) ? post.platforms : [];
  const used = [];
  if (lanes.includes('linkedin') && (post.liDocument || post.type === 'image')) used.push('linkedinFiles');
  if (lanes.includes('instagram') && (post.igPeople?.tags?.length || post.igPeople?.coauthors?.length)) used.push('instagramPeople');
  if (isBlueskyPost(post)) used.push('blueskyPosts');
  return used;
}

// May this post use the feature now? `heldBetas` is the read model's word (lib/plans.mjs) for what
// the standing, unedited approval was given with.
export const betaAllows = (post, feature) => betaOn(feature) || (post?.heldBetas || []).includes(feature);

// What a fresh approval was given with: the features that are on, and those an earlier approval
// already held.
export const betasAtApproval = (post) => usedBetas(post).filter((f) => betaAllows(post, f));

// A post with a new part goes out from this Mac: the cloud's engines do not know these parts and
// would send the post without them. (A picture that was never allowed for LinkedIn stays as it was.)
export const staysOnThisMac = (post) => usedBetas(post).some((f) => f !== 'linkedinFiles' || Boolean(post.liDocument) || betaAllows(post, f));

export const BETA_LABEL = Object.freeze({ linkedinFiles: 'pictures and PDFs on LinkedIn', instagramPeople: 'people on Instagram', blueskyPosts: 'posts on Bluesky' });
export const betaOffMessage = (feature) => `${BETA_LABEL[feature]} is switched off in this project (posting.beta.${feature}); the owner switches it on in the Studio`;
