// Mini repo library entry point.
import { refreshToken } from './auth/refresh.js';
import { pad, slugify } from './util.js';

/**
 * Run the demo flow once.
 */
export function main() {
  const token = refreshToken(null, 'demo');
  return pad(slugify(token), 8);
}
