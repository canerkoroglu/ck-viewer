/** True when a key event comes from a text field: single-letter shortcuts must not fire there (UI_UX §7). */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]')
}
