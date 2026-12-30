// What only the owner reads and switches: the messages, the download of a project and the backup
// (lib/messages.mjs, lib/export.mjs, lib/backup.mjs). Every read carries the Studio token.
// Also the one way a setting is stored from the page it belongs to (useSaveSetting).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, getOwnerJson, postJson, saveConfig, fetchConfig } from './api.js';
import { humanizeAction } from './failureCopy.js';
import { useLocale, useT } from './i18n.js';
import { showToast } from '../components/AppToast.jsx';

const owner = (key, path, options = {}) => ({ queryKey: key, queryFn: () => getOwnerJson(path), retry: 1, ...options });

export const useMessages = (enabled = true) => useQuery(owner(['messages'], '/api/messages', { enabled, refetchInterval: 60_000 }));
export const saveMessages = (set) => postJson('/api/messages', set);
export const testMessage = () => postJson('/api/messages/test', {});
export const resendMessage = () => postJson('/api/messages/resend', {});
export const muteCause = (key, muted) => postJson('/api/messages/mute', { key, muted });
export const findTelegram = (project) => postJson('/api/messages/telegram/find', project ? { project } : {});
export const confirmTelegram = (ref) => postJson('/api/messages/telegram/confirm', { ref });

// The keys of the agents (lib/agent-keys.mjs). A new key is in the answer of its creation only.
export const useAgentKeys = (enabled = true) => useQuery(owner(['agent-keys'], '/api/agent-keys', { enabled }));
export const createAgentKey = (name) => postJson('/api/agent-keys', { name });
export const removeAgentKey = (id) => postJson('/api/agent-keys/remove', { id });

const busy = (q) => (q.state.data?.running ? 1000 : 60_000);
export const useBackup = (enabled = true) => useQuery(owner(['backup'], '/api/backup', { enabled, refetchInterval: busy }));
export const useBackupFolders = (enabled = true) => useQuery(owner(['backup-folders'], '/api/backup/folders', { enabled }));
export const saveBackup = (set) => postJson('/api/backup', set);
export const runBackup = () => postJson('/api/backup/run', {});
export const listCopies = (folder) => postJson('/api/backup/copies', folder ? { folder } : {});
export const restoreProject = (set) => postJson('/api/backup/restore', set);
export const startRestored = (id, stopOriginal = false) => postJson('/api/backup/restore/start', { id, stopOriginal });
export const deleteRestored = (id) => postJson('/api/backup/restore/delete', { id });

export const useExportJob = (enabled = true) => useQuery(owner(['export'], '/api/export', { enabled, refetchInterval: (q) => (q.state.data?.job?.state === 'running' ? 700 : false) }));
export const useExportInfo = (project, enabled = true) => useQuery(owner(['export', 'info', project], `/api/export?project=${encodeURIComponent(project || '')}`, { enabled: enabled && Boolean(project), staleTime: 30_000 }));
export const startExport = (project, media) => postJson('/api/export', { project, media });
export const cancelExport = () => postJson('/api/export/cancel', {});
export const revealExport = () => postJson('/api/export/reveal', {});

// The numbers of a period as a file, into the same place as the other downloads.
export const saveNumbersTable = (ask) => postJson('/api/insights/table', ask);
export const revealNumbersTable = () => postJson('/api/insights/table/reveal', {});

// The report for a client: the PDF in Downloads, stopping it, showing the file. `made`: the one an agent made.
export const makeReport = (ask) => postJson('/api/report/pdf', ask, { timeoutMs: 120_000 });
export const stopReport = (clientId) => postJson('/api/report/stop', { clientId });
export const revealReport = (clientId, made = null) => postJson('/api/report/reveal', { clientId, ...(made ? { made } : {}) });

// What this user wants to see on a page. Stored by pendpost for all projects (lib/view-settings.mjs),
// so it is the same in every browser. A change shows at once and goes back if it cannot be stored;
// it names only what it changes, so two windows never undo each other.
const VIEW = (page) => ['view-settings', page];
export const useViewSettings = (page, enabled = true) => useQuery({ queryKey: VIEW(page), queryFn: () => getJson(`/api/view-settings?page=${page}`), enabled, retry: 1, refetchInterval: 60_000 });
export function useSaveView(page) {
  const store = useStore();
  const queryClient = useQueryClient();
  const send = (patch) => async () => {
    const before = queryClient.getQueryData(VIEW(page));
    await queryClient.cancelQueries({ queryKey: VIEW(page) });
    queryClient.setQueryData(VIEW(page), (now) => (now ? { ...now, ...patch, reset: undefined, sections: { ...(patch.reset ? now.defaults.sections : now.sections), ...patch.sections } } : now));
    try {
      const res = await postJson('/api/view-settings', { page, ...patch });
      queryClient.setQueryData(VIEW(page), res);
      return res;
    } catch (err) {
      queryClient.setQueryData(VIEW(page), before);
      throw err;
    }
  };
  return (patch, { done = null, undo = null } = {}) => store(send(patch), { done, undo: undo ? send(undo) : null });
}

// pendpost itself did not answer (as opposed to: it answered and refused).
export const isOffline = (err) => Boolean(err) && !err.code && (err.name === 'TypeError' || /HTTP 50[234]/.test(String(err.message)));

// Store one change. It goes through, or the caller's control goes back to what is stored and one
// line says so; "Try again" sends exactly that change (row X1). Resolves to whether it is stored.
export function useStore() {
  const t = useT();
  const run = async (send, { done = null, undo = null, action = null, after = null, refused = null } = {}) => {
    try {
      const res = await send();
      after?.(res);
      const text = typeof done === 'function' ? done(res) : done;
      const act = typeof action === 'function' ? action(res) : action;
      if (text) showToast({ text, action: undo ? { label: t('tray.undo'), onClick: () => run(undo, { after }) } : act, duration: undo || act ? 10_000 : null });
      return true;
    } catch (err) {
      if (refused?.(err)) return false; // said at the field itself
      if (isOffline(err) || err?.code === 'timeout') {
        showToast({ kind: 'error', text: t('place.notSaved'), action: { label: t('place.tryAgain'), onClick: () => run(send, { done, undo, action, after, refused }) }, duration: 30_000 });
      } else showToast({ kind: 'error', ...humanizeAction(err, t, { fallbackKey: 'place.refused' }) });
      return false;
    }
  };
  return run;
}

// A write to a project's settings that never fails because another write came first: read the newest
// revision and send the same value once more.
export const writeSetting = async (posting, clientId = undefined, rev = null) => {
  const send = async (r) => saveConfig(r, { posting }, clientId);
  try {
    return await send(rev || (await fetchConfig(clientId)).rev);
  } catch (err) {
    if (err?.code !== 'stale_write') throw err;
    return send((await fetchConfig(clientId)).rev);
  }
};

// save(posting, { done, undo: posting to go back to, clientId }) for a control on its own page.
export function useSaveSetting() {
  const store = useStore();
  const queryClient = useQueryClient();
  const after = () => Promise.all(['config', 'autonomy', 'accounts', 'agentFix', 'agentDiagnose', 'mediaAfterPost', 'plans', 'slots', 'calendar', 'radar', 'engage', 'insights'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  return (posting, { done = null, undo = null, clientId = undefined, refused = null } = {}) => store(
    () => writeSetting(posting, clientId),
    { done, undo: undo ? () => writeSetting(undo, clientId) : null, after, refused },
  );
}

// Dates in a sentence: "today at 09:31", "tomorrow at 09:31", "on 5 January at 09:31".
// `clockOf`: the clock of the page, where such a sentence stands beside other times.
export function useSay(clockOf = null) {
  const t = useT();
  const locale = useLocale() === 'de-CH' ? 'de-CH' : 'en-GB';
  const day = (x) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(x));
  const clock = clockOf || ((x) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(x)));
  const gap = (x) => { const a = new Date(x); const b = new Date(); return Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(b.getFullYear(), b.getMonth(), b.getDate())) / 86400e3); };
  const when = (x) => { const d = gap(x); return t(d === 0 ? 'place.when.today' : d === 1 ? 'place.when.tomorrow' : d === -1 ? 'place.when.yesterday' : 'place.when.day', { day: day(x), time: clock(x) }); };
  const longDay = (x) => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(x));
  const size = (n) => { const u = n >= 1e9 ? [1e9, 'GB', 1] : n >= 1e6 ? [1e6, 'MB', 0] : [1e3, 'KB', 0]; return `${Math.max(n > 0 ? 1 : 0, n / u[0]).toFixed(n >= 1e9 ? u[2] : 0)} ${u[1]}`; };
  return { day, clock, when, longDay, size };
}
