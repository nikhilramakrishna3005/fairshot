import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { BookingConfirmation, Hold, SeatMapEntry, ShowtimeDetail } from '../api/types.ts';

/**
 * Everything the checkout page needs about a hold. Captured when the hold is created and kept in
 * memory only. After a reload the password is gone too (credentials are never persisted), so the
 * customer must sign in again; GET /api/holds/{id} then rebuilds this session without extending
 * the hold.
 */
export interface CheckoutSession {
  hold: Hold;
  showtime: ShowtimeDetail;
  seats: SeatMapEntry[];
  /** Server time minus client time when the hold was created. */
  skewMs: number;
  ownerUsername: string;
}

interface CheckoutContextValue {
  sessions: Record<string, CheckoutSession>;
  bookings: Record<string, BookingConfirmation>;
  /** The latest hold this tab created for a customer and showtime; kept after its session is dropped. */
  lastHoldId: (ownerUsername: string, showtimeId: number) => string | null;
  saveSession: (session: CheckoutSession) => void;
  dropSession: (holdId: string) => void;
  saveBooking: (booking: BookingConfirmation) => void;
  clear: () => void;
}

function holdKey(ownerUsername: string, showtimeId: number): string {
  return `${ownerUsername}:${showtimeId}`;
}

const CheckoutContext = createContext<CheckoutContextValue | null>(null);

export function CheckoutProvider({ children }: { children: ReactNode }) {
  const [sessions, setSessions] = useState<Record<string, CheckoutSession>>({});
  const [bookings, setBookings] = useState<Record<string, BookingConfirmation>>({});
  // Lets the slot page ask the server what became of a hold after checkout dropped its session
  // (released, expired or paid), so it never offers a checkout that no longer exists.
  const [lastHolds, setLastHolds] = useState<Record<string, string>>({});

  const saveSession = useCallback((session: CheckoutSession) => {
    setSessions((current) => ({ ...current, [session.hold.holdId]: session }));
    setLastHolds((current) => ({ ...current, [holdKey(session.ownerUsername, session.hold.showtimeId)]: session.hold.holdId }));
  }, []);
  const lastHoldId = useCallback(
    (ownerUsername: string, showtimeId: number) => lastHolds[holdKey(ownerUsername, showtimeId)] ?? null,
    [lastHolds],
  );
  const dropSession = useCallback((holdId: string) => {
    setSessions((current) => {
      const { [holdId]: _dropped, ...rest } = current;
      return rest;
    });
  }, []);
  const saveBooking = useCallback((booking: BookingConfirmation) => {
    setBookings((current) => ({ ...current, [booking.bookingId]: booking }));
  }, []);
  const clear = useCallback(() => {
    setSessions({});
    setBookings({});
    setLastHolds({});
  }, []);

  const value = useMemo(
    () => ({ sessions, bookings, lastHoldId, saveSession, dropSession, saveBooking, clear }),
    [sessions, bookings, lastHoldId, saveSession, dropSession, saveBooking, clear],
  );
  return <CheckoutContext.Provider value={value}>{children}</CheckoutContext.Provider>;
}

export function useCheckoutSessions(): CheckoutContextValue {
  const value = useContext(CheckoutContext);
  if (!value) throw new Error('useCheckoutSessions must be used inside CheckoutProvider');
  return value;
}
