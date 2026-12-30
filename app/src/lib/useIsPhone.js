// useIsPhone - true below md (768px), the width where the planner's tray folds and the List's
// bulk bar floats at the bottom of the screen (planner bulk round 2). Reads matchMedia and follows
// it live; false where there is no matchMedia (a test DOM), so tests see the desktop layout.
import { useEffect, useState } from 'react';

const PHONE = '(max-width: 767px)';
const NARROW = '(max-width: 1023px)';

export const useIsPhone = () => useQueryMatch(PHONE);
// The post form shows its preview beside the text from here on (Tailwind lg).
export const useIsWide = () => !useQueryMatch(NARROW);

function useQueryMatch(QUERY) {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, [QUERY]);
  return phone;
}
