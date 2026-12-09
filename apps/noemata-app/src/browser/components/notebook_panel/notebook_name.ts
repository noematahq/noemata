/**
 * Human-readable notebook filenames in the spirit of generated worktree
 * names — `adjective-noun-hex6` (e.g. `thirsty-hoover-7a12e0`). The slug is the
 * file's stable identity; the editable title lives in frontmatter. The hex
 * suffix keeps names unique without coordinating against the existing set.
 */
const ADJECTIVES = [
  'amber',
  'bold',
  'brisk',
  'calm',
  'clever',
  'cosmic',
  'crisp',
  'dapper',
  'eager',
  'fuzzy',
  'gentle',
  'golden',
  'happy',
  'jolly',
  'lucky',
  'mellow',
  'nimble',
  'plucky',
  'quiet',
  'rapid',
  'silver',
  'spry',
  'sunny',
  'swift',
  'thirsty',
  'vivid',
  'witty',
  'zesty',
];

const NOUNS = [
  'badger',
  'beacon',
  'cedar',
  'comet',
  'ember',
  'falcon',
  'ferry',
  'garden',
  'harbor',
  'hoover',
  'island',
  'lagoon',
  'lantern',
  'maple',
  'meadow',
  'otter',
  'pebble',
  'pigeon',
  'quartz',
  'raven',
  'ridge',
  'sparrow',
  'thistle',
  'tundra',
  'valley',
  'walrus',
  'willow',
  'zephyr',
];

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export function generateNotebookName(): string {
  const hex = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, '0');
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}-${hex}`;
}
