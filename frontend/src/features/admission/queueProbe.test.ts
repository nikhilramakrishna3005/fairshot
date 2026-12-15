import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type ApiClient } from '../../api/client.ts';
import { clearProtectedSaleCache, probeProtectedSale, rememberProtectedSale } from './queueProbe.ts';

describe('probeProtectedSale', () => {
  beforeEach(() => clearProtectedSaleCache());

  it('treats 404 as unprotected and caches the result', async () => {
    let calls = 0;
    const api = {
      queue: async () => {
        calls += 1;
        throw new ApiError(404, 'NOT_FOUND', 'missing');
      },
    } as unknown as ApiClient;

    assert.equal(await probeProtectedSale(api, 10), false);
    assert.equal(await probeProtectedSale(api, 10), false);
    assert.equal(calls, 1);
  });

  it('caches a protected queue hit', async () => {
    let calls = 0;
    const api = {
      queue: async () => {
        calls += 1;
        return { showtimeId: 11, opensAt: 'x', windowClosesAt: 'y', drawCompleted: false };
      },
    } as unknown as ApiClient;

    assert.equal(await probeProtectedSale(api, 11), true);
    rememberProtectedSale(12);
    assert.equal(await probeProtectedSale(api, 12), true);
    assert.equal(calls, 1);
  });
});
