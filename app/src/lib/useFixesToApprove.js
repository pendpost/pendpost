// The agent changed these posts and they wait for a fresh approval. A fix the owner already
// approved (or a post that is gone) no longer asks for anything. Read by the "Needs you" tray, its
// folded header icon and the Projects table, so all three count the same line (one query:
// react-query shares it).
import { useAgentFixes, doneFixes } from './agentFix.js';
import { canApprovePost } from './postActions.js';

export function useFixesToApprove(posts, all = false) {
  const { data } = useAgentFixes({ all });
  return doneFixes(data).filter((f) => {
    const post = posts.find((p) => p.campaign === f.campaign && p.id === f.postId && (!f.clientId || !p.clientId || p.clientId === f.clientId));
    return post && canApprovePost(post);
  });
}
