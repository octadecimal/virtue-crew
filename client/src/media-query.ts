import { useMemo, useSyncExternalStore } from 'react';

/** From this window width the side rail shows and pages have room for a second column. The styles use the same number. */
export const wideWindow = 1024;

/** Whether the window is at least this many px wide. px here ignores the root font size, so larger text does not change the answer. */
export function useMinWidth(width: number) {
  const { subscribe, matches } = useMemo(() => {
    const query = window.matchMedia(`(min-width: ${width}px)`);
    return {
      subscribe(update: () => void) {
        query.addEventListener('change', update);
        return () => query.removeEventListener('change', update);
      },
      matches: () => query.matches,
    };
  }, [width]);
  return useSyncExternalStore(subscribe, matches);
}
