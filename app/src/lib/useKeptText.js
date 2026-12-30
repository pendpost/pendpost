// Keeps what is typed in a form and brings it back (lib/keptText.js holds the storage).
import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '../components/AppToast.jsx';
import { useT } from './i18n.js';
import { getWritingPrefs } from './writingPrefs.js';
import { writeKept, dropKept, listKept, newKeptId, holdKept, releaseKept, heldElsewhere } from './keptText.js';

// kind: 'post' | 'thread'. post: "campaign:id" of the post being edited, null for a new one.
// form: every value of the form. typed: whether it holds something worth keeping.
// extra: stored beside the values (base, conflicts, copyOf). apply(row): put a kept text into the
// form. clear(): put the form back to its start. isGone(post): a kept change whose post is gone is
// offered as a new post. fresh: opened with content of its own, so nothing is brought back over it.
export function useKeptText({ kind, client, post = null, form, typed, extra, apply, clear, isGone, fresh = false, resume }) {
  const t = useT();
  const [project] = useState(client || '');
  const id = useRef(null);
  if (!id.current) id.current = newKeptId();
  const stored = useRef(null); // the form as it stands in the browser, or null
  const done = useRef(false);
  const mounted = useRef(true);
  const [back, setBack] = useState(null);
  const [others, setOthers] = useState([]);
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(false);
  const json = JSON.stringify(form);
  const now = useRef({});
  // `go` as it was when this form was drawn: after a change of form, `resume` leads to the next one.
  now.current = { json, form, extra, apply, clear, isGone, t, resume, go: resume?.current };

  const rows = useCallback(() => listKept(project).filter((r) => r.kind === kind && r.id !== id.current
    && ((r.post || null) === post || (!post && r.post && now.current.isGone?.(r.post)))), [project, kind, post]);
  const look = useCallback(async () => {
    const busy = await heldElsewhere();
    if (mounted.current) setOthers(rows().map((r) => ({ ...r, elsewhere: busy.has(r.id), gone: Boolean(!post && r.post) })));
  }, [rows, post]);
  // Another tab took this text over: this tab keeps showing it, but writes only to a new place.
  const onLost = useCallback(() => {
    if (!mounted.current) return;
    id.current = newKeptId();
    stored.current = now.current.json;
    setMoved(true);
    setBack(null);
    look();
  }, [look]);
  const adopt = useCallback((row) => {
    id.current = row.id;
    stored.current = JSON.stringify(row.values);
    now.current.apply(row);
    setBack(row.at);
    setMoved(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    let live = true;
    (async () => {
      // "Waits in a list": it is offered above the form instead of standing in it.
      if (!fresh && !stored.current && getWritingPrefs().bring === 'now') {
        for (const row of rows()) {
          if (!post && row.post) continue; // a change to a post that is gone is only offered
          // eslint-disable-next-line no-await-in-loop
          if (await holdKept(row.id, { onLost })) {
            if (!live || stored.current) releaseKept(row.id);
            else adopt(row);
            break;
          }
        }
      }
      if (live) look();
    })();
    const onStorage = () => look();
    window.addEventListener('storage', onStorage);
    return () => {
      live = false;
      mounted.current = false;
      window.removeEventListener('storage', onStorage);
      releaseKept(id.current);
      if (stored.current && !done.current) {
        const go = now.current.resume?.current && now.current.go;
        showToast({ text: now.current.t('kept.left'), action: go ? { label: now.current.t('kept.keepWriting'), onClick: go } : null });
      }
    };
    // Runs once per form; the pieces it reads live in refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (done.current || json === stored.current) return;
    if (!typed) {
      if (stored.current) { dropKept(id.current); stored.current = null; setBack(null); }
      return;
    }
    holdKept(id.current, { onLost });
    const ok = writeKept({ id: id.current, client: project, kind, post, at: Date.now(), values: form, ...extra });
    if (ok) stored.current = json;
    setFailed(!ok);
    // `extra` travels with the values it belongs to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json, typed]);

  return {
    place: () => id.current, // which kept text the form holds
    back,
    others,
    failed,
    moved,
    // The text was saved: the kept copy goes.
    saved: () => { done.current = true; dropKept(id.current); stored.current = null; },
    // Empty form (or the saved post). The text can be brought back for 10 seconds.
    startOver: () => {
      const row = { id: id.current, client: project, kind, post, at: back || Date.now(), values: form, ...extra };
      dropKept(row.id);
      releaseKept(row.id);
      id.current = newKeptId();
      stored.current = null;
      setBack(null);
      clear();
      showToast({
        text: t(post ? 'kept.savedBack' : 'kept.emptied'),
        duration: 10_000,
        action: { label: t('kept.undo'), onClick: () => {
          writeKept(row);
          if (!mounted.current) return;
          releaseKept(id.current);
          holdKept(row.id, { onLost });
          adopt(row);
          look();
        } },
      });
    },
    // Another kept text into this form; the one that stood here stays kept.
    open: async (row) => {
      await holdKept(row.id, { steal: Boolean(row.elsewhere), onLost });
      if (!mounted.current) return;
      releaseKept(id.current);
      adopt(row);
      look();
    },
  };
}
