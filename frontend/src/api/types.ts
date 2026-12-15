// Mirrors the Spring Boot response records. Instants are ISO-8601 UTC strings; LocalDate is
// "yyyy-MM-dd" and LocalTime "HH:mm:ss" in the theater's time zone. BigDecimal arrives as a number.

export type Role = 'CUSTOMER' | 'THEATER_ADMIN';

/** Persisted on the catalog rows; decides movie vs appointment wording after refresh and deep links. */
export type ReservationDomain = 'MOVIE' | 'VISA';

export interface CurrentUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
}

export interface City {
  id: number;
  name: string;
  stateCode: string;
  timeZone: string;
}

export interface Language {
  code: string;
  name: string;
}

export interface Movie {
  id: number;
  title: string;
  durationMinutes: number;
  certification: string;
  releaseDate: string;
  originalLanguage: Language;
  genres: string[];
}

export interface ShowtimeSearchResult {
  showtimeId: number;
  movieId: number;
  movieTitle: string;
  certification: string;
  durationMinutes: number;
  language: Language;
  theaterId: number;
  theaterName: string;
  cityId: number;
  cityName: string;
  stateCode: string;
  screenId: number;
  screenName: string;
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStartTime: string;
  timeZone: string;
}

export interface ShowtimePage {
  items: ShowtimeSearchResult[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
}

export interface ShowtimeSearchParams {
  cityId?: number;
  date?: string;
  q?: string;
  language?: string;
  genre?: string;
  movieId?: number;
  page?: number;
  size?: number;
}

export type SeatCategory = 'STANDARD' | 'PREMIUM';

export interface PriceTier {
  category: SeatCategory;
  price: number;
  seatCount: number;
}

export interface ShowtimeDetail {
  showtimeId: number;
  status: 'SCHEDULED' | 'CANCELLED';
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
  timeZone: string;
  movie: Movie;
  language: Language;
  theater: { id: number; name: string; address: string; city: { id: number; name: string; stateCode: string } };
  screen: { id: number; name: string };
  prices: PriceTier[];
  reservationDomain: ReservationDomain;
}

/**
 * Effective seat status. On unprotected showtimes a hold past its expiry is reported as
 * AVAILABLE. On protected sales the stored status is shown: RELEASED and OFFERED are never
 * holdable until the allocator returns them to AVAILABLE.
 */
export type SeatStatus = 'AVAILABLE' | 'HELD' | 'BOOKED' | 'RELEASED' | 'OFFERED';

export interface SeatMapEntry {
  seatId: number;
  rowLabel: string;
  seatNumber: number;
  category: SeatCategory;
  price: number;
  status: SeatStatus;
}

export interface SeatMap {
  showtimeId: number;
  showtimeStatus: 'SCHEDULED' | 'CANCELLED';
  startsAt: string;
  seats: SeatMapEntry[];
  reservationDomain: ReservationDomain;
}

export interface Hold {
  holdId: string;
  showtimeId: number;
  seatIds: number[];
  status: 'ACTIVE' | 'CONVERTED' | 'RELEASED' | 'EXPIRED';
  expiresAt: string;
  reservationDomain: ReservationDomain;
}

export type PaymentScenario = 'SUCCESS' | 'DECLINE' | 'TIMEOUT';
export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'DECLINED' | 'UNKNOWN' | 'VOIDED';

export interface BookedSeat {
  seatId: number;
  rowLabel: string;
  seatNumber: number;
  category: SeatCategory;
  price: number;
}

export interface BookingConfirmation {
  bookingId: string;
  reference: string;
  status: 'CONFIRMED';
  paymentId: string;
  showtimeId: number;
  movieTitle: string;
  theaterName: string;
  screenName: string;
  city: string;
  startsAt: string;
  seats: BookedSeat[];
  totalAmount: number;
  confirmedAt: string;
  reservationDomain: ReservationDomain;
}

/** One entry of GET /api/bookings; localDate and localStartTime are in timeZone. */
export interface BookingSummary {
  bookingId: string;
  reference: string;
  status: 'CONFIRMED';
  showtimeId: number;
  movieTitle: string;
  theaterName: string;
  screenName: string;
  city: string;
  startsAt: string;
  localDate: string;
  localStartTime: string;
  timeZone: string;
  seats: BookedSeat[];
  totalAmount: number;
  confirmedAt: string;
  reservationDomain: ReservationDomain;
}

/** The signed-in customer's bookings, newest first. */
export interface BookingHistoryPage {
  items: BookingSummary[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
}

export interface PaymentResponse {
  paymentId: string;
  holdId: string;
  status: PaymentStatus;
  amount: number;
  /** Present exactly when status is SUCCEEDED. */
  booking: BookingConfirmation | null;
}

/** The JSON body of every backend error response. */
export interface ApiErrorBody {
  code: string;
  message: string;
  details: Record<string, unknown> | null;
}

export interface ScreenSummary {
  screenId: number;
  name: string;
  rowCount: number;
  seatCount: number;
  standardSeats: number;
  premiumSeats: number;
  /** True once any showtime exists, because its inventory references these seats. */
  layoutLocked: boolean;
}

export interface TheaterOverview {
  theaterId: number;
  name: string;
  address: string;
  city: City;
  screens: ScreenSummary[];
}

export type ShowtimeStatus = 'SCHEDULED' | 'CANCELLED';

export interface ScheduleEntry {
  showtimeId: number;
  screenId: number;
  screenName: string;
  movieId: number;
  movieTitle: string;
  languageCode: string;
  status: ShowtimeStatus;
  startsAt: string;
  endsAt: string;
  localStartTime: string;
  localEndTime: string;
  seatCount: number;
  bookedSeats: number;
  heldSeats: number;
  /** Null when the screen has no seats of that category. */
  standardPrice: number | null;
  premiumPrice: number | null;
}

export interface TheaterSchedule {
  theaterId: number;
  date: string;
  timeZone: string;
  showtimes: ScheduleEntry[];
}

export interface ScreenSeatView {
  seatId: number;
  rowLabel: string;
  seatNumber: number;
  category: SeatCategory;
}

export interface ScreenDetail {
  screenId: number;
  theaterId: number;
  name: string;
  layoutLocked: boolean;
  seats: ScreenSeatView[];
}

export interface SeatLayoutRow {
  rowLabel: string;
  seatCount: number;
  category: SeatCategory;
}

export interface NewShowtimeRequest {
  movieId: number;
  screenId: number;
  languageCode: string;
  startsAtLocal: string;
  standardPrice: number;
  premiumPrice: number;
}

export interface CreatedShowtime {
  showtimeId: number;
  theaterId: number;
  screenId: number;
  movieId: number;
  languageCode: string;
  status: ShowtimeStatus;
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStartTime: string;
  timeZone: string;
  seatCount: number;
}

export interface CancelledShowtime {
  showtimeId: number;
  theaterId: number;
  screenId: number;
  status: ShowtimeStatus;
}

export interface NotificationItem {
  id: string;
  eventId: string;
  bookingId: string;
  eventType: string;
  reference: string | null;
  createdAt: string;
}

export interface NotificationPage {
  items: NotificationItem[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
}

/** Mirrors com.moviebooking.admission.EntryStatus. */
export type EntryStatus = 'WAITING' | 'ADMITTED' | 'OFFERED' | 'CONSUMED' | 'FORFEITED' | 'CLOSED';

/** Mirrors com.moviebooking.admission.EntryBand (JSON field {@code band}). */
export type QueueBand = 'OPENING' | 'LATE';

/** GET /api/showtimes/{id}/queue and POST /api/admin/showtimes/{id}/admission-queue. */
export interface QueueView {
  showtimeId: number;
  opensAt: string;
  windowClosesAt: string;
  drawCompleted: boolean;
}

export interface AdmissionGrant {
  admissionId: string;
  expiresAt: string;
}

/** GET/POST queue entry body. {@code position} is null before the draw ranks the entry. */
export interface EntryView {
  showtimeId: number;
  status: EntryStatus;
  band: QueueBand;
  rank: number | null;
  position: number | null;
  joinedAt: string;
  drawCompleted: boolean;
  admission: AdmissionGrant | null;
}

/** GET /api/admissions/{admissionId}. */
export interface AdmissionView {
  admissionId: string;
  showtimeId: number;
  status: EntryStatus;
  expiresAt: string;
}

/** GET /api/showtimes/{id}/offer. */
export interface OfferView {
  showtimeId: number;
  seatId: number;
  expiresAt: string;
  entryStatus: EntryStatus;
}

/** Body of POST /api/admin/showtimes/{id}/admission-queue. */
export interface ProtectShowtimeRequest {
  opensAt: string;
  openingWindowSeconds: number;
}

/** GET /api/visa/categories. {@code code} is derived from the seeded category title. */
export interface VisaCategory {
  categoryId: number;
  code: string;
  name: string;
  disclaimer: string;
  reservationDomain: ReservationDomain;
}

/** GET /api/visa/consulates. Simulated consular locations; {@code timeZone} is an IANA zone. */
export interface VisaConsulate {
  consulateId: number;
  name: string;
  city: string;
  stateCode: string;
  timeZone: string;
  address: string;
  disclaimer: string;
  reservationDomain: ReservationDomain;
}

export interface VisaFee {
  amount: number;
  currency: string;
}

/**
 * GET /api/visa/slots and /api/visa/slots/{id}. {@code slotId} is the underlying showtime id, so
 * queue, offer, hold and payment calls reuse it. Local times are ISO-8601 with the zone's offset.
 */
export interface VisaSlot {
  slotId: number;
  consulate: { id: number; name: string; timeZone: string };
  category: { id: number; code: string; name: string };
  startsAt: string;
  endsAt: string;
  localStartsAt: string;
  localEndsAt: string;
  timeZone: string;
  capacity: number;
  fee: VisaFee;
  protected: boolean;
  disclaimer: string;
  reservationDomain: ReservationDomain;
}

/** One bookable capacity unit of a slot; {@code seatId} is what hold requests send. */
export interface VisaUnit {
  seatId: number;
  label: string;
  status: SeatStatus;
  fee: number;
}

export interface VisaInventory {
  slotId: number;
  units: VisaUnit[];
  disclaimer: string;
  reservationDomain: ReservationDomain;
}

export interface VisaSlotQuery {
  consulateId: number;
  categoryId: number;
  date: string;
}
