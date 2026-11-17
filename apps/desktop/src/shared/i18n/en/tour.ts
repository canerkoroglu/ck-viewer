export const tour = {
  label: 'Tour',
  skip: 'Skip tour',
  skipShortcut: 'Skip tour (Esc)',
  stepOf: 'Step {n} of {total}',
  steps: {
    look: {
      title: 'Look closer',
      body: 'Space opens Quick Look over the grid; Enter or a double-click opens the full viewer. Arrow keys move, ⇧ extends the selection.'
    },
    rate: {
      title: 'Rate and cull',
      body: '0–5 sets stars, P picks, X rejects, U clears the flag, 6–9 add colour labels — in the grid, Quick Look and the viewer.'
    },
    search: {
      title: 'Search everything',
      body: 'Words, people, places and dates — or rules like rating:>=4 year:2025. Search runs on this Mac.'
    },
    goto: {
      title: 'Go to any folder',
      body: 'Type part of a folder name or paste a path to jump there. ⌥↑ / ⌥↓ step through folders, ⌥← goes to the enclosing one.'
    },
    people: {
      title: 'People and places',
      body: 'Faces are recognised on this Mac and grouped into people; the Map shows where photos were taken.'
    },
    safety: {
      title: 'What’s safe',
      body: 'Sidecars, catalog backups, offline mode and today’s network requests at a glance. Deleted photos stay in Recently Deleted for 30 days.'
    }
  },
  keys: { space: 'Space', enter: 'Enter' }
} as const
