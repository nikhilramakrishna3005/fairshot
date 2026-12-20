# FairShot threat model

- **Status:** Specification (Task 02, 2026-12-14). The mitigations marked "Implemented" exist since Tasks 05 and 06
  and are covered by the named tests. "Inherited" marks protections from Cinéva. Anti-hoarding cooldowns are not built.
- **Related:** [`fairness-model.md`](fairness-model.md), [`benchmark-methodology.md`](benchmark-methodology.md).

## 1. The claim, and its limit

**FairShot reduces speed-based advantages. It does not eliminate bots or fake identities.**

Randomized ranking within the opening window and exclusive offers for released seats remove the
benefit of being faster: lower latency, earlier polling, or more parallel requests. They do
nothing about **how many identities** a party controls. A randomized lottery gives each entry an
equal chance, so whoever controls more entries gets proportionally more chances. Preventing
that requires identity verification, which FairShot does not implement.

Every result FairShot publishes must state which identity assumption it was measured under.

## 2. Assets

| Asset | Why it matters |
|---|---|
| Seat inventory of a protected showtime | Scarce; the thing being allocated. |
| Queue order (ranks, draw randomness) | Decides who gets a turn. |
| Admission IDs and offers | Each grants one turn. |
| Payment attempts and the provider ledger | Money must be captured at most once and refunded when no booking results. |
| Benchmark data and seeds | Published claims depend on them being reproducible and honest. |

## 3. Identity assumption

- **Primary experiment: one account per verified person.** Each synthetic participant, genuine
  or bot, controls exactly one account. This models a deployment where identity verification
  exists outside FairShot (for example, a government or bank-verified identity for visa
  appointments). FairShot itself verifies nothing.
- **Multiple-account experiment (separate).** Bot operators control *k* accounts each. This
  experiment exists to show the limitation in §1, not to claim resistance
  ([`benchmark-methodology.md`](benchmark-methodology.md) §5).
- Accounts are Cinéva's local demo-style accounts (HTTP Basic, seeded users). Real identity
  verification is deferred.

## 4. Actors

| Actor | Capability assumed |
|---|---|
| Genuine user | One account; ordinary latency; acts once and waits. |
| Speed bot | One account (primary experiment); low latency; starts early, polls continuously, retries immediately. |
| Multi-account operator | *k* accounts, each behaving like a speed bot (multiple-account experiment only). |
| Hoarder | Holds seats with no intent to pay, then lets the hold expire or releases it. |
| Curious client | Inspects API responses and tries to guess or reuse IDs. |
| Operator / insider | Out of scope (§7). |

## 5. Threats and responses

| # | Threat | Response | Status |
|---|---|---|---|
| T1 | **Speed advantage on initial inventory**: faster clients lock seats first. | Every opening-window entry gets a random rank; nobody is admitted before the draw. | Implemented (D3): `AdmissionDrawTest`, `AdmissionQueueApiIT` |
| T2 | **Speed advantage on released inventory**: frequent pollers catch seats the moment a hold expires. | Released seats are inaccessible to direct holds while eligible customers wait; they are offered exclusively in rank order. Lazy takeover is disabled on protected showtimes. | Implemented (D7, D8, D10): `OfferAllocationIT`, `OfferConcurrencyIT` |
| T3 | **Queue skipping**: calling the hold endpoint directly. | Holds on protected showtimes require a valid admission or offer, consumed in the hold transaction. | Implemented (D5, D6): `ProtectedHoldIT` |
| T4 | **Guessing or replaying admission IDs.** | 128-bit `SecureRandom` IDs, distinct from entry IDs, bound to the owning customer, valid for 120 s, single-use (consumed with the hold). Another customer's ID is answered like an unknown one. | Implemented (D5, D18): `ProtectedHoldIT`, `ProtectedConcurrencyIT` |
| T4a | **Using an admission to grab released seats**, bypassing exclusive offers. | An admission claims only seats whose stored status is `AVAILABLE`; expired `HELD`, `RELEASED` and `OFFERED` seats are refused even when nobody is waiting ([`fairness-model.md`](fairness-model.md) §6.2). | Implemented: `ProtectedHoldIT`, `OfferConcurrencyIT` |
| T5 | **Duplicate entries from one account.** | `UNIQUE (queue_id, customer_id)`. | Implemented (D2): `AdmissionQueueApiIT`, `ProtectedConcurrencyIT` |
| T6 | **Multiple accounts per person (Sybil).** | **Not mitigated.** Requires identity verification outside FairShot. The effect on ranks is quantified offline (Task 09D, [`account-multiplicity-results.md`](account-multiplicity-results.md)); the full-stack multiple-account experiment has not been run. | Out of scope |
| T7 | **Hoarding**: holding seats without paying, denying them to others. | Inherited: holds expire after a fixed TTL and an expired hold never converts. FairShot: one seat per hold and one turn per entry on protected showtimes, and released seats go to the next person in line rather than back into a race. Optional: anti-hoarding cooldowns, measured for false positives. | Inherited and implemented; cooldowns not built |
| T8 | **Predicting the draw.** | Production uses `SecureRandom`. Seeded generators exist only in test and benchmark profiles and must not be enabled elsewhere. | Implemented: `RandomConfigTest` |
| T9 | **Joining at a precise instant** to land in or out of the window. | Inside the window, timing is irrelevant. At the boundary, the injected `Clock` decides, using the server's time, not the client's. | Implemented: `QueueEntryRulesTest` |
| T10 | **Double charge or charge without booking.** | Inherited: idempotency keys, one in-flight attempt per hold, ledger fence, late captures voided. Unresolved `UNKNOWN` outcomes remain a documented limitation (no scheduled reconciliation). | Inherited |
| T11 | **Reading other customers' data** (holds, payments, entries, offers). | Inherited 404 policy for other customers' resources, extended to queue entries, admissions and offers. | Inherited; extended to entries, admissions and offers |
| T12 | **Flooding the queue or API** (denial of service). | **Not mitigated.** No rate limiting, CDN or bot detection in the MVP. | Out of scope |
| T13 | **Credential stuffing / password guessing** against HTTP Basic. | Not mitigated beyond BCrypt hashing. Benchmark-only synthetic users use cost-4 hashes and exist only in benchmark databases; every other account keeps the default cost. The local stack is HTTP only and not deployable as is. | Out of scope |

## 6. What the benchmark can and cannot show

- It can show whether randomization removes the correlation between **network latency** and
  **booking success** for one-account-per-person participants.
- It can show how released inventory is distributed between genuine users and bots.
- It **cannot** show resistance to real bots: synthetic bots behave as scripted, and real
  operators adapt.
- It **cannot** show anything about identity fraud, since every account is synthetic.

## 7. Out of scope

- Real identity verification, CAPTCHAs, device fingerprinting and behavioral bot detection.
- Rate limiting, a virtual waiting room in front of the application, CDN or edge protection.
- Insider manipulation of the queue or the draw (no tamper-evident audit log in the MVP).
- Transfer or resale of bookings after purchase.
- HTTPS, real authentication and secure deployment.
