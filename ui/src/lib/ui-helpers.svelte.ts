// REQ: API-003, API-006, OBS-035 — small behaviours of the Settings pages and the wall displays, kept in one place: a
// copy that says so, a button that is off while its request runs, and a button that asks twice. Each returns state
// the page reads (`on`, `is`); the words stay with the page, which owns the messages.

// REQ: API-005 — every Copy button of the UI writes through here. The UI is plain HTTP on the LAN by default, where a
// browser has no clipboard API, so there the copy command takes the text from a text area.

/** Writes `text` to the clipboard. False where the browser let it be written neither way: the caller then says so. */
export async function copyText(text: string): Promise<boolean> {
  // Only an HTTPS or localhost page has this. Without it nothing is awaited here, and the command below runs in the click.
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Refused: the command may still do it.
    }
  }
  return copyByCommand(text);
}

/** The text in a text area out of sight, selected, and the copy command; the area goes and the focus comes back. */
function copyByCommand(text: string): boolean {
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  // Fixed, so that focusing it scrolls nothing; 16px, below which iOS Safari zooms in on a focused field.
  area.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
  document.body.append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length); // iOS Safari: `select()` alone takes nothing from a read-only area.
    return document.execCommand('copy'); // false, not an exception, where the browser refuses
  } catch {
    return false;
  } finally {
    area.remove();
    before?.focus({ preventScroll: true });
  }
}

/** Selects what `el` shows, so that Ctrl+C takes it; a closed `<details>` it sits in is opened, to show it. */
export function selectElementText(el: Element | null | undefined) {
  if (!el) return;
  const box = el.closest('details');
  if (box) box.open = true;
  getSelection()?.selectAllChildren(el);
}

/** `on` is true for `ms` after a copy that worked. `failed` is true after one that did not, and stays until the next
 * copy or `reset()`: what is shown once must not be lost by believing it was copied. */
export function useCopied(ms = 2000) {
  let state = $state<'idle' | 'copied' | 'failed'>('idle');
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(timer));
  const reset = () => {
    clearTimeout(timer);
    state = 'idle';
  };
  return {
    get on() {
      return state === 'copied';
    },
    get failed() {
      return state === 'failed';
    },
    reset,
    /** `shown` is the element on the page that shows `text`: it is selected when the copy did not work. */
    async copy(text: string, shown?: Element | null) {
      reset();
      const ok = await copyText(text);
      if (ok) {
        state = 'copied';
        timer = setTimeout(reset, ms);
      } else {
        state = 'failed';
        selectElementText(shown);
      }
      return ok;
    },
  };
}

/** `on` is true while the function given to `run` runs; a call while one runs does nothing. */
export function useBusy() {
  let on = $state(false);
  return {
    get on() {
      return on;
    },
    async run(f: () => Promise<unknown>) {
      if (on) return;
      on = true;
      try {
        await f();
      } finally {
        on = false;
      }
    },
  };
}

/** A button that asks twice: `hit(key)` arms the key and returns false; a second `hit` of it within `ms` returns true. Arming
 * another key, `clear()` and the time run out disarm it. */
export function useArmed(ms = 4000) {
  let key = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(timer));
  const clear = () => {
    clearTimeout(timer);
    key = null;
  };
  return {
    clear,
    is: (k: string) => key === k,
    hit(k: string) {
      const again = key === k;
      clear();
      if (!again) {
        key = k;
        timer = setTimeout(clear, ms);
      }
      return again;
    },
  };
}
