import { useEffect, useRef } from 'react';

// One Escape closes ONE layer: the topmost open menu, popover, dialog or slide-over, never
// the stack beneath it. Every layer that closes on Escape registers here instead of adding
// its own document listener. Two listeners on the same node both fire whatever either does
// (stopPropagation only stops OTHER nodes), which is how a single Escape on the post
// detail's "..." menu used to close the menu AND the whole post detail.
//
// The order is mount order: a layer opened later sits above the ones opened before it (a
// confirm over the post detail, a menu inside a dialog). One shared listener on `document`
// in the bubble phase calls only the top layer.
//
// Escape that something nearer the focus already handled is left alone. Radix layers
// (Popover, Tooltip, Select) dismiss in the capture phase and mark the event
// defaultPrevented; an inline editor reverting its value on Escape does the same. Either
// way that keypress was spent, so no registered layer closes as well.

const layers = [];

function onKeyDown(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || !layers.length) return;
  const top = layers[layers.length - 1];
  e.preventDefault();
  e.stopPropagation();
  top.handler.current?.(e);
}

function add(layer) {
  if (!layers.length && typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);
  layers.push(layer);
}

function remove(layer) {
  const i = layers.lastIndexOf(layer);
  if (i !== -1) layers.splice(i, 1);
  if (!layers.length && typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
}

// Register `onEscape` as a layer while `active` is true. The handler is read through a
// ref, so a fresh closure every render never re-orders the stack.
export function useEscapeLayer(onEscape, active = true) {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return undefined;
    const layer = { handler };
    add(layer);
    return () => remove(layer);
  }, [active]);
}

// Test seam: how many layers are open right now.
export function openEscapeLayers() {
  return layers.length;
}
