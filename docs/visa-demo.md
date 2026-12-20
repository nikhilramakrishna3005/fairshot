# Visa appointment demo: randomized admission and exclusive reallocation

- **Status:** Implemented demo tooling (Task 08D). The visa experience is a **simulation**:
  FairShot is an independent engineering project, not affiliated with the U.S. Department of
  State, any U.S. embassy or consulate, or any official visa scheduling provider. No real
  appointments are created, fees and payments are simulated, and no personal or immigration data
  is collected.
- **Works on any day.** The demo schedules a fresh release on demand instead of relying on the
  seeder's calendar-bound slots.

## What the demo shows

1. **Randomized admission.** Everyone who joins during a release's registration window gets the
   same chance: when the window closes, entries are ranked at random. Joining first gives no advantage.
2. **Exclusive, one-at-a-time admission.** Admissions are issued in rank order. Each admitted
   applicant may reserve one interview slot before their admission expires (120 s on this stack).
3. **Exclusive reallocation.** If the holder releases the interview slot, it is never put back on
   open sale while someone is waiting. It is offered to the next person in line alone, who has
   60 s to accept.

## The flow in pictures

Screenshots of the running application on the demo stack (2026-12-20), with the demo accounts Alice and Bob and simulated appointments. They are
unedited apart from compression. The draw is random, so in your run the roles can be swapped.

**1. Landing page.** The panel on the right is an illustration and is labeled as one.

![Landing page with the headline Fair access. Not fastest access.](screenshots/visa/1-landing.webp)

**2. Appointment discovery.** Category, consulate, day and time.

![Appointment discovery with visa categories, consulates and a calendar](screenshots/visa/2-discovery.webp)

**3. Waiting room.** Alice has joined. The draw runs when the registration window closes.

![Waiting room with a countdown to the draw](screenshots/visa/3-waiting-room.webp)

**4. Admitted.** The draw admitted Alice. There are two minutes to choose the interview slot.

![Admitted applicant with the admission countdown and the interview slot picker](screenshots/visa/4-admitted.webp)

**5. Appointment held.** The slot is held during the simulated checkout. Alice releases it instead of paying; Alice's page then shows *Hold released*, with no way back to checkout.

![Simulated checkout with the hold countdown](screenshots/visa/5-appointment-held.webp)

**6. Exclusive offer.** The slot goes to Bob alone, who has 60 seconds to accept.

![Exclusive offer to the next applicant in line with a countdown](screenshots/visa/6-exclusive-offer.webp)

**7. Confirmed.** Bob accepted and paid with the simulated card.

![Confirmed simulated appointment with its reference](screenshots/visa/7-confirmed.webp)

## Demo video

[`demo/fairshot-visa-demo.mp4`](demo/fairshot-visa-demo.mp4?raw=true) (download; GitHub does not play it in the browser): 70 seconds, 1920 × 1080, captions, no sound. It shows one real run on the demo stack on 2026-12-20, recorded from
two browser sessions at the same time and driven by a script. Added in editing: title cards, captions and orange rings that mark clicks. Cut: sign-in and most
of the registration window, which is marked in the video. Nothing on the application's pages was changed. The draw is random, so the
winner differs between runs: in the video Bob is admitted first, in the screenshots above Alice.

## Commands

The demo runs as its own throwaway Compose project, `fairshot-demo` (database `fairshot_demo`, its
own volume, <http://localhost:3977>, production-like TTLs). It never touches the main stack on
port 3000 or the Playwright stack on port 3200. Prerequisites: Docker, Node 22.18+, and a `.env`
copied from `.env.example`.

```bash
scripts/visa-demo.sh up                              # build and start; provisions the slot admin
scripts/visa-demo.sh release --units 1 --window 90   # a fresh protected release, opening now
scripts/visa-demo.sh status <slotId>                 # window, entries (rank/position), units
scripts/visa-demo.sh join <slotId> e2e.alice e2e.bob # optional: more entrants via the API
scripts/visa-demo.sh reset                           # wipe the demo database and start again
scripts/visa-demo.sh down                            # stop and delete the demo stack
```

`release` options: `--units 1|2` (capacity; 1 makes scarcity visible with two people),
`--window <seconds>` (registration window, default 90), `--opens-in <seconds>` (default 0; use for
example `--opens-in 120` to show the "Registration opens soon" countdown first), and
`--category F-1|B1-B2|H-1B`. It prints the release's IST times and the URL to open.

`release` and `status` call only the public and admin HTTP APIs (`scripts/visa-demo.mjs`). The
admin account `e2e.visa-admin` exists only in throwaway databases: `scripts/visa-demo.sh up`
creates it with `scripts/sql/visa-test-admin.sql`, which refuses any database other than
`fairshot_demo` or `fairshot_e2e`. The driver refuses to talk to ports 3000 and 3200.

## Walkthrough (two browser windows)

Use two separate browser sessions, for example a normal window and a private window, because
each session keeps its sign-in in memory only. Accounts are the public local demo accounts
listed in the README.

| Window | Account | Password |
|---|---|---|
| A | `alice` | `alice-demo-pass` |
| B | `bob` | `bob-demo-pass` |

1. `scripts/visa-demo.sh release --units 1 --window 90` and open the printed
   `/appointments/<slotId>` URL in both windows. Sign in (**Sign in** in the header) as alice in
   A and bob in B.
2. **Registration window.** Both windows show *Registration is open* with a countdown to the
   window's close. Click **Join the waiting room** in both. Each switches to *You're in. The draw
   is pending* with a countdown to the draw.
3. **Draw.** When the window closes, both entries are ranked at random at the same moment. With
   one interview slot, one window shows *You're admitted* with a 2-minute admission countdown and
   the interview-slot picker; the other shows *You're next* with its position in line and draw
   rank, all taken from the server. Which window wins changes from run to run.
4. **Reserve.** In the admitted window choose **Interview slot 1** and click **Reserve**. The
   simulated checkout opens with *Appointment held for* and the appointment summary in IST.
5. **Release.** Instead of paying, click **Release appointment and go back**. That window returns to
   the appointment page and shows *Hold released*, with no checkout link. The interview slot
   does not return to open sale: within a couple of seconds the other window switches to
   *Exclusive appointment offer* with a 60-second countdown, and the availability panel shows the
   unit as *Held for the line*.
6. **Accept.** In the offered window click **Accept exclusive offer**, choose **Card approved**
   and pay. *Appointment confirmed* shows the reference, consulate, IST time, interview slot and
   simulated fee. **My reservations** lists it as an appointment.

Variations:

- **Bigger draw.** Before the window closes, `scripts/visa-demo.sh join <slotId> e2e.alice e2e.bob`
  adds two more entrants. `status <slotId>` then shows four random ranks. The exclusive offer
  goes to whoever is next in line, which may be an API-only account without a browser window, so
  keep to the two windows when you want to show the offer itself.
- **Expiry.** Let the admission (120 s) or the offer (60 s) run out instead of acting: the window
  shows *Your turn expired*, and the next person in line moves up. An account cannot rejoin the
  same release, so run `release` again for another round.
- **Seeded slots.** A fresh stack (`reset`) also opens 5-minute registration windows on all the
  seeder's slots for the next five weekdays, browsable at `/appointments`.

## Resetting

Every `release` creates a new appointment slot, so you can repeat the walkthrough indefinitely
without resetting. `scripts/visa-demo.sh reset` wipes the demo database (bookings included);
`down` removes the stack and volume.

## Limits

- Reallocation covers temporary holds that expire or are released before payment. Applicants cannot cancel a confirmed
  appointment, so a cancelled appointment is never offered to the next person.
- Identity is a local demo account; FairShot does not verify identity and does not stop one person
  from using several accounts ([`threat-model.md`](threat-model.md)).
- Each appointment time has its own waiting room. Joining several releases at once is not prevented
  ([`proposals/visa-appointment-architecture.md`](proposals/visa-appointment-architecture.md) §5).
- **Status can be stale across tabs.** The appointment page reads a used admission's reservation
  status when it opens, from the server and from what its own tab remembers. Credentials and
  holds are kept in memory per tab. If the hold is paid or released in another tab, the page keeps
  showing the earlier status until it is reloaded or opened again. The server still decides: paying
  from a stale checkout is refused with *This hold is no longer active*, and nothing is charged. A tab that did not create the hold shows the neutral *Admission used* while
  the hold is active, without a checkout link. Booking lookup reads the 50 newest bookings.
- The first recordings (2026-12-15, Task 08D, two WebM files) were kept outside the repository and are replaced by the demo video above.
