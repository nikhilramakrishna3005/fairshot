# Smoke runs after the C9 fix, 2026-12-20 (Task 09C.3)

Four runs at commit `55b85d6`, the first version with the fix for the allocator deadlock: both policies, both scenarios, extended condition,
200 participants, 50 seats. **Smoke runs are not measurements.** They must not be compared with or added to the Task 09C results.

| | FCFS opening drop | FairShot opening drop | FCFS released inventory | FairShot released inventory |
|---|---|---|---|---|
| Valid; invariant checker passed | yes | yes | yes | yes |
| Seats sold of 50 | 50 | 50 | 50 | 50 |
| Offers made | n/a | 7 | n/a | 5 |
| Long lock waits (200 ms or more) | 0 | 0 | 0 | 0 |
| Requests refused with `SEATS_BUSY` | 0 | 0 | 0 | 0 |

They show that the fixed version works normally in the benchmark stack. **They do not prove the fix:** the measured version had nine incidents in
557 offers, so 12 offers would usually show none either way. The proof is `AllocatorLockOrderIT`, which forces the deadlock and fails without the fix.

All four runs also passed the per-run checks of `verify_measurements.py`, called with the plan generator's smoke option (`--max-accounts 200`).
