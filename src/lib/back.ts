import { useEffect, useRef } from "react";

// Android's back gesture walks the browser history. Without help, back from an
// open sheet or a sub-screen closes the whole app. While anything that "back"
// should close is open, keep one extra history entry; a back press pops it and
// closes the top-most layer instead.

interface Layer {
  close: () => void;
}

const layers: Layer[] = [];
/** Our extra history entry is in place. */
let guarded = false;
/** We called history.back() ourselves and its popstate hasn't arrived yet. */
let removing = false;

function ensureGuard() {
  if (layers.length > 0 && !guarded && !removing) {
    history.pushState({ backGuard: true }, "");
    guarded = true;
  }
}

function onPopState() {
  guarded = false;
  if (removing) {
    removing = false;
  } else {
    // The user pressed back: close the top-most layer.
    const top = layers.pop();
    top?.close();
  }
  ensureGuard();
}

if (typeof window !== "undefined") window.addEventListener("popstate", onPopState);

function release(layer: Layer) {
  const i = layers.indexOf(layer);
  if (i < 0) return; // already closed by a back press
  layers.splice(i, 1);
  if (layers.length === 0 && guarded && !removing) {
    // Closed from the UI: take our entry back off so the next back press
    // isn't swallowed.
    removing = true;
    history.back();
  }
}

/**
 * While `open` is true, the back button calls `onBack` instead of leaving the
 * app. Layers stack: back closes the most recently opened one first.
 */
export function useBackLayer(open: boolean, onBack: () => void) {
  const ref = useRef(onBack);
  ref.current = onBack;
  useEffect(() => {
    if (!open) return;
    const layer: Layer = { close: () => ref.current() };
    layers.push(layer);
    ensureGuard();
    return () => release(layer);
  }, [open]);
}
