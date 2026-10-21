// Tests for token refresh behaviour.
import { refreshToken } from '../src/auth/refresh.js';

describe('refresh', () => {
  it('refreshes the access token', async () => {
    const client = { post: async () => ({ data: { accessToken: 'fresh' } }) };
    const token = await refreshToken(client, 'stored');
    expect(token).toBe('fresh');
  });
});
