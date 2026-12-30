// The weekly posting times of each network and the time that did better so far
// (lib/posting-times.mjs on the server; betas posting.beta.slots and posting.beta.bestTime).
import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, postJson, useAccounts, useConfig } from './api.js';
import { isOffline, useStore } from './ownerData.js';
import { PLATFORMS, visiblePlatforms } from './format.js';

export const getPostingTimes = (networks, clientId = null) => getJson(`/api/slots/times?${new URLSearchParams({ networks: networks.join(','), ...(clientId ? { clientId } : {}) })}`);
const send = (changes, clientId) => postJson('/api/slots/times', { actor: 'owner', changes, ...(clientId ? { clientId } : {}) });

// The networks to show: the ones this project posts to, plus the ones asked for.
export function useTimeNetworks(asked = [], clientId = null) {
  const { data: accounts } = useAccounts();
  const { data: config } = useConfig(true);
  const own = clientId ? [] : visiblePlatforms(accounts, config?.posting);
  return PLATFORMS.filter((p) => own.includes(p) || asked.includes(p));
}

export function usePostingTimes({ networks = [], clientId = null, enabled = true }) {
  return useQuery({
    queryKey: ['slots', 'times', clientId || '', networks.join()],
    queryFn: () => getPostingTimes(networks, clientId),
    enabled,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

// ---------- the planned posts that stand at a time that was taken away ----------

// Kept while the Studio is open: { project: [{ campaign, postId, scheduledAt, networks, time, day, ... }] }.
let left = {};
const readers = new Set();
const setLeft = (project, list) => { left = { ...left, [project]: list }; readers.forEach((fn) => fn(left)); };
const keyOf = (p) => `${p.campaign}/${p.postId}`;
const addLeft = (project, list) => {
  if (!list?.length) return;
  const fresh = new Set(list.map(keyOf));
  setLeft(project, [...(left[project] || []).filter((p) => !fresh.has(keyOf(p))), ...list]);
};
export const dropLeft = (project, gone) => {
  const keys = new Set(gone.map(keyOf));
  const before = left[project] || [];
  setLeft(project, before.filter((p) => !keys.has(keyOf(p))));
  return () => addLeft(project, before.filter((p) => keys.has(keyOf(p))));
};

const threadOf = (posts, campaign, post) => {
  const all = [...posts].filter(([k]) => k.startsWith(`${campaign}/`)).map(([, p]) => p);
  const byId = new Map(all.map((p) => [p.id, p]));
  const root = (p) => { let r = p; for (let i = 0; r.xReplyTo && byId.has(r.xReplyTo) && i < 100; i += 1) r = byId.get(r.xReplyTo); return r.id; };
  return all.filter((p) => root(p) === root(post) && p.status !== 'posted');
};

// Worked out anew each time: a time that came back, a post that moved or went out clears its entry.
export function useLeft(project, clientId = null) {
  const [all, setAll] = useState(left);
  useEffect(() => { readers.add(setAll); setAll(left); return () => { readers.delete(setAll); }; }, []);
  const list = (project && all[project]) || [];
  const enabled = list.length > 0;
  const lanes = [...new Set(list.flatMap((p) => p.networks))].sort();
  const { data: times } = usePostingTimes({ networks: lanes, clientId, enabled });
  const { data: plans } = useQuery({ queryKey: clientId ? ['plans', clientId] : ['plans'], queryFn: () => getJson(clientId ? `/api/plans?clientId=${encodeURIComponent(clientId)}` : '/api/plans'), enabled });
  if (!enabled || !times?.on?.slots || times.project !== project || !plans) return [];
  const posts = new Map((plans.campaigns || []).flatMap((c) => (c.posts || []).map((p) => [`${c.id}/${p.id}`, p])));
  return list.flatMap((p) => {
    const now = posts.get(keyOf(p));
    const networks = p.networks.filter((n) => now?.platforms?.includes(n) ?? true); // it may have left one since
    if (!now || !networks.length || Date.parse(now.scheduledAt) !== Date.parse(p.scheduledAt) || now.status === 'posted' || !(Date.parse(p.scheduledAt) > Date.now())) return [];
    if (times.networks.some((n) => networks.includes(n.network) && n.times?.[p.time]?.includes(p.day))) return [];
    // The parts of a thread go together: one approved part makes it a move of something approved.
    return [{ ...p, networks, approved: threadOf(posts, p.campaign, now).some((x) => x.approval === 'approved') }];
  });
}

// ---------- changing the times ----------

// edit(make, say): make() -> the changes, as single days (`days: { "17:30": { add, remove } }`), so two
// windows on the same time both keep theirs. It is worked out on what stands there at that
// moment, one after the other, so two quick clicks both count. Stored at once, with one Undo.
// `inline`: the caller shows `failed` where the times are, else a toast says it.
export function useTimesEdit({ clientId = null, inline = false } = {}) {
  const store = useStore();
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState(null);
  const line = useRef(Promise.resolve());
  const after = (res) => {
    if (!res?.networks) return;
    addLeft(res.project, res.left);
    queryClient.setQueriesData({ queryKey: ['slots', 'times'] }, (old) => (old?.project === res.project ? { ...old, networks: old.networks.map((n) => res.networks.find((x) => x.network === n.network) || n) } : old));
    for (const key of ['slots', 'config', 'plans']) queryClient.invalidateQueries({ queryKey: [key] });
  };
  const go = (make, say) => {
    let back = null;
    setFailed(null);
    return store(
      async () => { const changes = await make(); if (!changes?.length) return null; const res = await send(changes, clientId); back = res.undo.changes; return res; },
      {
        done: (res) => (res?.changed ? say : null),
        undo: () => send(back, clientId),
        after,
        // Said in the window itself, where the times are.
        refused: (err) => { if (!inline || (!isOffline(err) && err?.code !== 'timeout')) return false; setFailed({ again: () => go(make, say) }); return true; },
      },
    );
  };
  const edit = (make, say) => {
    line.current = line.current.then(() => go(make, say));
    return line.current;
  };
  // A network as it is known this moment, also between two answers that no screen has drawn yet.
  const viewOf = (network) => queryClient.getQueriesData({ queryKey: ['slots', 'times', clientId || ''] }).map(([, d]) => d?.networks?.find((n) => n.network === network)).filter(Boolean).at(-1);
  return { edit, viewOf, failed, clear: () => setFailed(null) };
}
