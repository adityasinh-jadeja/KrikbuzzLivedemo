import { useSyncExternalStore } from 'react';

export type Layout = 'phone' | 'tablet' | 'desktop';

// The same widths as styles.css.
const tablet = window.matchMedia('(min-width: 56.01rem)');
const desktop = window.matchMedia('(min-width: 75.01rem)');
const read = (): Layout => (desktop.matches ? 'desktop' : tablet.matches ? 'tablet' : 'phone');
const follow = (changed: () => void) => {
  for (const q of [tablet, desktop]) q.addEventListener('change', changed);
  return () => { for (const q of [tablet, desktop]) q.removeEventListener('change', changed); };
};

export const useLayout = (): Layout => useSyncExternalStore(follow, read);
