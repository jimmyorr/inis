/**
 * Small inline SVG icons shared by the HUD, board and dialogs (`src/ui/icons.js`).
 * Every icon is drawn in a 12x12 box and takes its color from `currentColor`.
 */

const SHAPES = {
  // Territories where you are present
  reach: '<path d="M6 .8 10.6 3.4v5.2L6 11.2 1.4 8.6V3.4Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  // Opposing settlers you lead
  rule: '<circle cx="6" cy="3.3" r="2.5" fill="currentColor"/><path d="M1.2 11.4c0-3 2-4.6 4.8-4.6s4.8 1.6 4.8 4.6Z" fill="currentColor"/>',
  // Sacred Groves
  grove: '<circle cx="6" cy="4.3" r="3.9" fill="currentColor"/><path d="M5.1 7h1.8v4.6H5.1Z" fill="currentColor"/>',
  hillfort: '<path d="M1.2 1h2.2v1.8h1.5V1h2.2v1.8h1.5V1h2.2v10.2H7.4V8.4a1.4 1.4 0 0 0-2.8 0v2.8H1.2Z" fill="currentColor"/>',
  hearth: '<path d="M6 .6 11.7 6H10v5.2H7.4V7.8H4.6v3.4H2V6H.3Z" fill="currentColor"/>',
  table: '<rect x="1" y="2.6" width="6" height="8.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.2 1h5.6a1.2 1.2 0 0 1 1.2 1.2v7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
};

/** Bare shapes, for placing inside an existing SVG. */
export function iconShape(name) {
  return SHAPES[name] || '';
}

/** Standalone decorative icon. Give the surrounding element the accessible name. */
export function icon(name, size = 11) {
  return `<svg class="ui-icon" viewBox="0 0 12 12" width="${size}" height="${size}" aria-hidden="true">${iconShape(name)}</svg>`;
}
