// The ONE dropdown of the Studio (owner, 28.12.2026). It replaced the native <select>, whose popup
// the operating system places OVER the field; this one opens below it and flips above only when
// there is no room. It keeps the native call shape, so a field reads like any other in JSX:
//   <Select id="x" value={v} onChange={(e) => set(e.target.value)} className={`${FIELD} w-full`}>
//     <option value="a">A</option>
//   </Select>
// <option> (with `disabled`), <optgroup label>, arrays and fragments all work as children; they
// are read as data, never rendered. As in a native select, onChange fires only on a real change,
// always with a string, and a value that matches no option shows the first one that can be picked.
//
// The list lives in the house Popover: portalled, so no dialog or scroll area cuts it off.
// Accessibility is the ARIA select-only combobox: focus stays on the field, which points at the
// active option (aria-activedescendant). Arrows, Home/End, PageUp/PageDown and type-ahead move,
// Enter, Space or Tab pick, Escape closes the list and nothing else. Name it with
// <label htmlFor> or aria-label; a wrapping <label> would read the value as part of the name.
import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, Fragment } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from './Popover.jsx';
import { MENU_ITEM_HEIGHT } from './recipes.js';

const PAGE = 6;
const TYPE_AHEAD_MS = 600;

// The words of an <option>: strings and numbers, however JSX split them.
const textOf = (node) => Children.toArray(node)
  .map((c) => (isValidElement(c) ? textOf(c.props.children) : String(c))).join('');

function readOptions(children, group = null, out = []) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const { props } = child;
    if (child.type === 'option') {
      const label = textOf(props.children);
      out.push({ value: String(props.value ?? label), label, disabled: Boolean(props.disabled), group });
    } else if (child.type === 'optgroup') {
      readOptions(props.children, props.label, out);
    } else {
      readOptions(props.children, group, out);
    }
  });
  return out;
}

export function Select({
  value, onChange, children, className = '', wrapClassName = 'w-full', disabled = false, id, name, ref, onKeyDown, 'aria-label': label, ...props
}) {
  const uid = useId();
  const optionId = (i) => `${uid}-option-${i}`;
  const options = readOptions(children);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const triggerRef = useRef(null);
  const listRef = useRef(null);
  const typed = useRef({ text: '', at: 0 });
  // Only the keyboard scrolls the list: following the pointer would move it under the finger.
  const follow = useRef(false);

  const matched = options.findIndex((o) => o.value === String(value ?? ''));
  const selected = matched >= 0 ? matched : options.findIndex((o) => !o.disabled);
  const current = options[selected];
  // A disabled choice that is still showing ("Choose a campaign") is a prompt, not an answer.
  const prompt = Boolean(current?.disabled);

  const setRefs = (el) => {
    triggerRef.current = el;
    if (typeof ref === 'function') ref(el); else if (ref) ref.current = el;
  };

  const move = (i) => { follow.current = true; setActive(i); };
  // The nearest option that can be picked from `from`, walking by `step`; stays put at the ends.
  const walk = (from, step) => {
    for (let i = from; i >= 0 && i < options.length; i += step) if (!options[i].disabled) return i;
    return -1;
  };
  const show = (at = selected) => {
    if (disabled || !options.length) return;
    // Safari does not focus a clicked button; the keys below need the focus here.
    triggerRef.current?.focus();
    move(options[at]?.disabled ? walk(0, 1) : at);
    setOpen(true);
  };
  const pick = (i) => {
    const option = options[i];
    if (option?.disabled) return;
    setOpen(false);
    if (option && option.value !== String(value ?? '')) onChange?.({ target: { value: option.value, id, name } });
  };

  // One letter pressed again walks its matches; more letters narrow down to one label.
  const typeAhead = (char) => {
    const now = Date.now();
    const text = (now - typed.current.at > TYPE_AHEAD_MS ? '' : typed.current.text) + char.toLocaleLowerCase();
    typed.current = { text, at: now };
    const same = [...text].every((c) => c === text[0]);
    const needle = same ? text[0] : text;
    const base = open ? active : selected;
    const start = same ? base + 1 : Math.max(base, 0);
    for (let n = 0; n < options.length; n += 1) {
      const i = (start + n) % options.length;
      if (!options[i].disabled && options[i].label.trim().toLocaleLowerCase().startsWith(needle)) return i;
    }
    return -1;
  };

  const handleKeyDown = (e) => {
    onKeyDown?.(e);
    if (e.key === 'Escape') {
      // Radix may already have closed the list for this keypress: it is spent either way.
      if (open || e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
      return;
    }
    if (e.key === 'Tab') { if (open) pick(active); return; }
    if (disabled || e.ctrlKey || e.metaKey) return;
    // Like a native select, the field keeps its keys: a type-ahead "r" must never reach the
    // post detail's "r = reject" shortcut.
    e.stopPropagation();
    const typing = typed.current.text && Date.now() - typed.current.at <= TYPE_AHEAD_MS;
    if (e.key === 'Enter' || (e.key === ' ' && !typing)) {
      e.preventDefault();
      if (open) pick(active); else show();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); return; }
      if (e.altKey && e.key === 'ArrowUp') { pick(active); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = walk(active + step, step);
      if (next >= 0) move(next);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const edge = e.key === 'Home' ? walk(0, 1) : walk(options.length - 1, -1);
      if (open) move(edge); else show(edge);
    } else if (open && (e.key === 'PageDown' || e.key === 'PageUp')) {
      e.preventDefault();
      const down = e.key === 'PageDown';
      const to = down ? Math.min(active + PAGE, options.length - 1) : Math.max(active - PAGE, 0);
      const next = walk(to, down ? -1 : 1);
      if (next >= 0) move(next);
    } else if (e.key.length === 1 && !e.altKey) {
      e.preventDefault();
      const hit = typeAhead(e.key);
      if (!open) show(hit >= 0 ? hit : selected); else if (hit >= 0) move(hit);
    }
  };

  // Keep the active option in view by scrolling the list alone (scrollIntoView would also move
  // the page while Radix still measures the popover offscreen).
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = open && follow.current ? list?.querySelector('[data-active]') : null;
    if (!row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = Math.max(0, row.offsetTop - MENU_ITEM_HEIGHT / 2);
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + MENU_ITEM_HEIGHT / 2;
  }, [open, active]);

  // A field switched off while its list is open puts the list away.
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  return (
    <Popover open={open} onOpenChange={(next) => (next ? show() : setOpen(false))}>
      <span className={`relative inline-flex min-w-0 ${wrapClassName}`}>
        <PopoverTrigger asChild>
          <button
            {...props}
            ref={setRefs}
            type="button"
            id={id}
            name={name}
            aria-label={label}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
            data-value={String(value ?? '')}
            disabled={disabled}
            onKeyDown={handleKeyDown}
            className={`${className} relative min-w-0 pr-8 text-left disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <span className={`block truncate ${prompt ? 'text-zinc-500 dark:text-zinc-400' : ''}`}>{current?.label}</span>
            <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          </button>
        </PopoverTrigger>
      </span>
      <PopoverContent
        ref={listRef}
        role="listbox"
        aria-label={label}
        aria-labelledby={label ? undefined : id}
        tabIndex={-1}
        sideOffset={4}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        // The focus never leaves the field, so pressing an option must not take it.
        onMouseDown={(e) => e.preventDefault()}
        className="max-h-[min(20rem,var(--radix-popover-content-available-height,20rem))] min-w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-1rem)] relative overflow-y-auto overscroll-contain text-sm text-zinc-900 scrollbar-soft dark:text-zinc-100"
      >
        {options.map((o, i) => (
          <Fragment key={`${o.value}-${i}`}>
            {o.group && o.group !== options[i - 1]?.group ? (
              <div role="presentation" className="px-2.5 pb-1 pt-2 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">{o.group}</div>
            ) : null}
            <div
              id={optionId(i)}
              role="option"
              aria-selected={i === selected}
              aria-disabled={o.disabled || undefined}
              data-value={o.value}
              data-active={i === active ? '' : undefined}
              onPointerMove={() => { if (!o.disabled && i !== active) { follow.current = false; setActive(i); } }}
              onClick={() => pick(i)}
              className={`flex min-h-11 items-center gap-2 rounded-lg px-2.5 py-2 ${o.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} ${i === active ? 'bg-zinc-900/5 dark:bg-white/10' : ''}`}
            >
              <span className="min-w-0 flex-1 break-words">{o.label}</span>
              <Check size={14} className={`shrink-0 text-brand dark:text-brand-light ${i === selected ? '' : 'invisible'}`} aria-hidden="true" />
            </div>
          </Fragment>
        ))}
      </PopoverContent>
    </Popover>
  );
}
