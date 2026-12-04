import { useCallback, useRef } from 'react';

export function useDialogViewport() {
  const cleanup = useRef<() => void>(() => {});
  return useCallback((element: HTMLElement | null) => {
    cleanup.current();
    const viewport = window.visualViewport;
    if (!element || !viewport) return;
    let frame = 0;
    const resize = () => {
      cancelAnimationFrame(frame);
      if (viewport.scale !== 1) {
        element.style.removeProperty('--dialog-viewport-height');
        element.style.removeProperty('--dialog-viewport-top');
        return;
      }
      element.style.setProperty('--dialog-viewport-height', `${viewport.height}px`);
      element.style.setProperty('--dialog-viewport-top', `${viewport.offsetTop}px`);
      frame = requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (!(focused instanceof HTMLElement) || !element.contains(focused)) return;
        focused.scrollIntoView({ block: 'nearest' });
        const footer = element.querySelector('.dialog-actions');
        if (footer) {
          const overlap = focused.getBoundingClientRect().bottom - footer.getBoundingClientRect().top;
          if (overlap > 0) element.scrollTop += overlap / (Number(getComputedStyle(document.body).zoom) || 1);
        }
      });
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    element.addEventListener('focusin', resize);
    cleanup.current = () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      element.removeEventListener('focusin', resize);
    };
  }, []);
}
