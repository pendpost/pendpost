// The three features that are still being tried out (posting.beta, lib/network-betas.mjs), each with a
// switch of its own per project. Only the owner's Studio may flip one.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useConfig, saveConfig, fetchConfig } from './api.js';
import { humanizeAction } from './failureCopy.js';
import { useT } from './i18n.js';

export const NET_BETAS = ['linkedinFiles', 'instagramPeople', 'blueskyPosts'];

export function useBetas() {
  const t = useT();
  const queryClient = useQueryClient();
  const { data } = useConfig(true);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const on = (feature) => data?.posting?.beta?.[feature] === true;
  const set = (feature, value) => save(feature, { beta: { [feature]: value } });
  // posting: a part of the settings that belongs to one of them. key: what is busy meanwhile.
  const save = async (key, posting) => {
    setBusy(key);
    setProblem(null);
    const send = (rev) => saveConfig(rev, { posting });
    try {
      // Something else saved a setting meanwhile: read once more, send the same choice.
      await send(data?.rev).catch(async (err) => { if (err?.code !== 'stale_write') throw err; return send((await fetchConfig()).rev); });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      for (const key of ['assets', 'plans']) queryClient.invalidateQueries({ queryKey: [key] });
      return true;
    } catch (err) {
      setProblem(humanizeAction(err, t, { fallbackKey: 'net.beta.failed' }).text);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { on, set, save, posting: data?.posting, busy, problem, ready: Boolean(data?.rev) };
}
