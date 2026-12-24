import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

// A click follows the lifted finger or button, so rows wait this long before moving.
const clickSettle = 300;

// Tells when Crew rows are in use: a row has focus or is being pressed on a page
// the member is looking at. `releases` changes each time that use may have ended.
export function useRowHold() {
  const [rows, setRows] = useState<HTMLElement | null>(null);
  const element = useRef<HTMLElement | null>(null);
  // On from the press until the click has had time to follow the release.
  const pressed = useRef(false);
  const [releases, release] = useReducer((count: number) => count + 1, 0);
  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node;
    setRows(node);
  }, []);
  const held = useCallback(() => document.visibilityState === 'visible' && document.hasFocus() &&
    (pressed.current || Boolean(element.current?.contains(document.activeElement))), []);

  useEffect(() => {
    if (!rows) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    // Nodes with a finger on them.
    const touched = new Set<EventTarget>();
    const lifts = ['touchend', 'touchcancel'] as const;
    function forget() {
      for (const node of touched) for (const type of lifts) node.removeEventListener(type, lifted);
      touched.clear();
    }
    function press() {
      window.clearTimeout(timer);
      pressed.current = true;
    }
    function lift(wait: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        pressed.current = false;
        release();
      }, wait);
    }
    function end() {
      forget();
      pressed.current = false;
      lift(0);
    }
    // The press is over once no finger is left on the screen.
    function lifted(event: Event) {
      if (!touched.size || (event as TouchEvent).touches.length > 0) return;
      forget();
      if (event.type === 'touchend') lift(clickSettle);
      else end();
    }
    // Something other than a release may have ended use. A press or its wait goes on.
    function recheck() {
      if (!pressed.current) lift(0);
    }

    rows.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' && event.button === 0) press();
    }, { signal });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      window.addEventListener(type, event => {
        // A touch scroll cancels its pointer with the finger still down; the touch events follow it.
        if (event.pointerType === 'touch' || !pressed.current) return;
        if (type === 'pointerup') lift(clickSettle);
        else end();
      }, { signal });
    }
    rows.addEventListener('touchstart', event => {
      press();
      // Listen on the touched node too: one that a refresh removes no longer bubbles to the window.
      touched.add(event.target!);
      for (const type of lifts) event.target!.addEventListener(type, lifted, { passive: true });
    }, { signal, passive: true });
    // And on the window, for a last finger that lifts outside the rows.
    for (const type of lifts) window.addEventListener(type, lifted, { signal, passive: true });
    rows.addEventListener('focusout', event => {
      if (!rows.contains(event.relatedTarget as Node | null)) recheck();
    }, { signal });
    window.addEventListener('blur', end, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') end();
      else recheck();
    }, { signal });

    return () => {
      controller.abort();
      forget();
      window.clearTimeout(timer);
      pressed.current = false;
    };
  }, [rows]);

  return { ref, element, held, releases };
}
