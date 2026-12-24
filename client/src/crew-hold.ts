import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

// A click follows the lifted finger or button, so rows wait this long before moving.
const clickSettle = 300;

// Tells when Crew rows are in use: a row has focus or is being pressed on a page
// the member is looking at. `releases` changes each time that use may have ended.
export function useRowHold() {
  const [rows, setRows] = useState<HTMLElement | null>(null);
  const element = useRef<HTMLElement | null>(null);
  const pressed = useRef({ pointer: false, touch: false });
  const [releases, release] = useReducer((count: number) => count + 1, 0);
  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node;
    setRows(node);
  }, []);
  const held = useCallback(() => document.visibilityState === 'visible' && document.hasFocus() &&
    (pressed.current.pointer || pressed.current.touch || Boolean(element.current?.contains(document.activeElement))), []);

  useEffect(() => {
    if (!rows) return;
    const press = pressed.current;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    function ended(delay = 0) {
      window.clearTimeout(timer);
      timer = window.setTimeout(release, delay);
    }
    function leave() {
      press.pointer = press.touch = false;
      ended();
    }

    rows.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' && event.button === 0) press.pointer = true;
    }, { signal });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      window.addEventListener(type, event => {
        // A touch scroll cancels its pointer with the finger still down; the touch events follow it.
        if (event.pointerType === 'touch' || !press.pointer) return;
        press.pointer = false;
        ended(type === 'pointerup' ? clickSettle : 0);
      }, { signal });
    }
    rows.addEventListener('touchstart', event => {
      press.touch = true;
      // Listen on the touched node: one that a refresh removes no longer bubbles here.
      const lifted = (last: Event) => {
        press.touch = (last as TouchEvent).touches.length > 0;
        if (!press.touch) ended(last.type === 'touchend' ? clickSettle : 0);
      };
      event.target!.addEventListener('touchend', lifted, { signal, once: true });
      event.target!.addEventListener('touchcancel', lifted, { signal, once: true });
    }, { signal, passive: true });
    rows.addEventListener('focusout', event => {
      if (!rows.contains(event.relatedTarget as Node | null)) ended();
    }, { signal });
    window.addEventListener('blur', leave, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') leave();
      else ended();
    }, { signal });

    return () => {
      controller.abort();
      window.clearTimeout(timer);
      press.pointer = press.touch = false;
    };
  }, [rows]);

  return { ref, element, held, releases };
}
