/** Words and phrases shared across features. Feature-specific text belongs in the feature's own namespace. */
export const common = {
  ok: 'OK',
  cancel: 'Cancel',
  close: 'Close',
  done: 'Done',
  save: 'Save',
  delete: 'Delete',
  remove: 'Remove',
  rename: 'Rename',
  edit: 'Edit',
  undo: 'Undo',
  continue: 'Continue',
  back: 'Back',
  next: 'Next',
  reset: 'Reset',
  clear: 'Clear',
  show: 'Show',
  none: 'None',
  loading: 'Loading…',
  restartNow: 'Restart Now',
  /** Photo count, e.g. "1 photo" / "1,234 photos". */
  photos: '{count, plural, one {# photo} other {# photos}}',
  selected: '{count, number} selected'
} as const
