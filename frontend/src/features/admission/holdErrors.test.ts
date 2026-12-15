import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../../api/client.ts';
import { describeProtectedHoldError } from './holdErrors.ts';

describe('describeProtectedHoldError', () => {
  it('maps admission and offer codes to copy', () => {
    assert.equal(describeProtectedHoldError(new ApiError(409, 'ADMISSION_REQUIRED', 'x'))?.title, 'Admission required');
    assert.equal(describeProtectedHoldError(new ApiError(409, 'ADMISSION_EXPIRED', 'x'))?.title, 'Your admission expired');
    assert.equal(describeProtectedHoldError(new ApiError(409, 'ADMISSION_ALREADY_USED', 'x'))?.title, 'Admission already used');
    assert.equal(describeProtectedHoldError(new ApiError(409, 'PROTECTED_SALE_ONE_SEAT', 'x'))?.title, 'One seat only');
    assert.equal(describeProtectedHoldError(new ApiError(409, 'OFFER_EXPIRED', 'x'))?.title, 'Offer expired');
    assert.equal(describeProtectedHoldError(new ApiError(409, 'OFFER_ALREADY_USED', 'x'))?.title, 'Offer already accepted');
  });

  it('extracts conflict seat ids for SEATS_UNAVAILABLE', () => {
    const notice = describeProtectedHoldError(
      new ApiError(409, 'SEATS_UNAVAILABLE', 'taken', { seatIds: [10, 11] }),
    );
    assert.deepEqual(notice?.conflictSeatIds, [10, 11]);
  });

  it('handles network failures', () => {
    assert.equal(describeProtectedHoldError(new ApiError(0, 'NETWORK_ERROR', 'down'))?.title, 'Connection lost');
  });

  it('returns null for codes with dedicated UI elsewhere', () => {
    assert.equal(describeProtectedHoldError(new ApiError(409, 'ACTIVE_HOLD_EXISTS', 'x', { holdId: 'h1' })), null);
    assert.equal(describeProtectedHoldError(new ApiError(409, 'SHOWTIME_CLOSED', 'x')), null);
  });
});
