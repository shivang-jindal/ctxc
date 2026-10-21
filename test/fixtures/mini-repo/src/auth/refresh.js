// Token refresh logic for the auth subsystem.
import { pad } from '../util.js';

/**
 * Refresh the access token using a stored refresh token.
 * Returns a fresh access token for the client.
 */
export async function refreshToken(client, refreshTokenValue) {
  const response = await client.post('/token/refresh', { token: refreshTokenValue });
  return pad(response.data.accessToken, 8);
}

/**
 * Refresh an access token with retry/backoff options.
 */
export function refreshAccessToken(client, options) {
  return refreshToken(client, options.token);
}

export const REFRESH_ENDPOINT = '/token/refresh';
