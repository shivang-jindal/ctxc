// Shared helpers for the mini repo.

/**
 * Pad a string to the given width.
 */
export function pad(value, width) {
  return String(value).padStart(width, ' ');
}

export const DEFAULT_WIDTH = 12;

/**
 * Turn a name into a slug.
 */
export function slugify(name) {
  return name.toLowerCase().replace(/\s+/g, '-');
}
