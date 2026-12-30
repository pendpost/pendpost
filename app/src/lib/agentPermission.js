// What the owner lets his agents do (lib/agent-permission.mjs): one state for the Settings card, the
// sign on every page, the question on top and the daily summary.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getOwnerJson, postJson } from './api.js';
import { useStore } from './ownerData.js';

export const KINDS = ['w', 'c', 'a', 't', 'p', 'd', 'm'];
const KEY = ['agent-permission'];

export const useAgentPermission = (enabled = true) => useQuery({ queryKey: KEY, queryFn: () => getOwnerJson('/api/agent-permission'), enabled, retry: 1, refetchInterval: 15_000 });

export function useChangePermission() {
  const store = useStore();
  const queryClient = useQueryClient();
  const after = () => ['agent-permission', 'config', 'plans', 'activity', 'autonomy'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  const send = (path) => (body, options = {}) => store(() => postJson(path, body), { ...options, after: (res) => { options.after?.(res); after(); } });
  return { change: send('/api/agent-permission'), answer: send('/api/agent-permission/answer') };
}

// "agent:claude-code" -> "Claude Code", or the name the owner gave it.
export const agentName = (actor, names = {}) => names?.[actor]
  || String(actor || '').replace(/^agent:/, '').split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

// The whole list, by kind: [text key, what it is worth with the permission]. null = works.
export const WHOLE_LIST = [
  ['w', 'write'], ['c', 'comments'],
  ['a', 'approve'], ['a', 'rules'], ['a', 'restore'], ['a', 'unconfirmed', 'look'],
  ['t', 'radarReply'], ['t', 'respond'], ['t', 'watch'],
  ['p', 'clients'], ['p', 'projects'], ['p', 'beta'], ['p', 'messages'], ['p', 'people'], ['p', 'phone', 'you'], ['p', 'radarTools', 'stays'],
  ['d', 'connect', 'login'], ['d', 'disconnect', 'later'], ['d', 'backup', 'later'], ['d', 'cloud', 'later'], ['d', 'update', 'later'],
  ['m', 'plan', 'later'], ['m', 'numbers'],
];

// The settings a request can be about, in words. Anything else is "a setting".
export const ABOUT = ['autoApprove', 'approvalExpiryHours', 'slotSlipMinutes', 'lateApproval', 'overdueGraceSeconds', 'savedTexts', 'relationshipMemory', 'notify', 'digest', 'insights', 'agent', 'review', 'beta', 'radar', 'planner'];
