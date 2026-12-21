import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isCinemaPath } from './navigation.ts';

describe('isCinemaPath', () => {
  it('is true for the movie pages, seat maps and the theater admin', () => {
    for (const path of ['/movies', '/movies/', '/movies/7', '/showtimes/12/seats', '/admin']) assert.equal(isCinemaPath(path), true, path);
  });

  it('is false for the visa pages and the shared reservation pages', () => {
    for (const path of ['/', '/appointments', '/appointments/42', '/checkout/abc', '/bookings/abc', '/tickets', '/notifications', '/moviesx', '/administrator']) {
      assert.equal(isCinemaPath(path), false, path);
    }
  });
});
