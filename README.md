# FairShot

**Fair access to scarce reservations: a randomized admission queue, measured against first come, first served.**

In March 2025 the US Embassy in India cancelled about 2,000 visa appointments that, it said, had been made using bots, and suspended the
scheduling privileges of the accounts involved. It said it had "zero tolerance for agents and fixers" who break its scheduling rules
([The News Minute](https://www.thenewsminute.com/news/us-embassy-in-india-cancels-2000-visa-appointments-over-scheduling-fraud),
[Moneycontrol](https://www.moneycontrol.com/news/india/us-cancels-2000-visa-appointments-in-india-made-by-bots-12977613.html)).

When scarce appointments go to whoever sends a request first, applicants who pay for automation get an advantage that ordinary applicants
refreshing a page by hand cannot match. FairShot explores how a booking system can take away the reward for being fastest, so that paying for
speed does not buy an unfair advantage.

FairShot replaces the race with a **random draw**. Everyone who joins during the opening registration window has one entry per account and the same
chance per entry; later joiners line up behind them in arrival order. Applicants are then admitted a few at a time, and a slot whose temporary hold
expires or is released is **offered to the next person in line** instead of the fastest one. FairShot does not detect bots: an automated applicant
still gets an entry, but joining first during the registration window no longer gives it a head start.

> **This is a research prototype, not a visa booking service.** FairShot is an independent engineering project. It is not affiliated with any government, embassy or
> scheduling provider, creates no real appointments and is not deployed anywhere. All participants in the experiments are simulated.

In simulated sales with patient customers, 27.7% of simulated humans got a booking instead of 18.8%. The price was a median wait of 157 s instead of 5 s,
and when customers leave within a minute, FairShot fails.

| The draw is pending: joining first gives no advantage | A released slot is offered to one person only |
|---|---|
| [![Waiting room with a countdown to the random draw](docs/screenshots/visa/3-waiting-room.webp)](docs/screenshots/visa/3-waiting-room.webp) | [![Exclusive offer with a 60-second countdown](docs/screenshots/visa/6-exclusive-offer.webp)](docs/screenshots/visa/6-exclusive-offer.webp) |

**[Download the demo video](docs/demo/fairshot-visa-demo.mp4?raw=true)** (MP4, 70 s, 2.4 MB, captions, no sound) or [see every step](docs/visa-demo.md#the-flow-in-pictures). Real application,
fictional accounts.

### What the experiments show

500 seats, 2,000 simulated participants, 40 accepted benchmark runs. Medians of five runs, when sales open to everyone at once (the opening drop):

![Opening drop. Left: with customers who wait up to 10 minutes, 27.7% of simulated humans and 28.5% of simulated sniper bots got a booking under FairShot, against 18.8% and 100% under first come, first served; the equal-chance rate is 27.8%. Right: both policies sold all 500 seats when customers waited, but FairShot sold only 2 of 500 when customers left within a minute](docs/figures/headline-opening-drop.png)

**Close to an equal chance, in this scenario.** If every participant willing to pay had the same chance, 500 of 1,800 would book: **27.8%**. With
customers who wait up to ten minutes, FairShot's simulated humans booked at **27.7%**, and its simulated snipers at 28.5%. This is one simulated
scenario, not proof of perfect fairness, and the result does not hold everywhere: **when customers leave within a minute, FairShot sold 2 of 500
seats**, humans with 20 ms of simulated delay saw no consistent improvement, and a person with many accounts still has many chances.

<sub>Chart drawn by [`benchmarks/analysis/headline_chart.py`](benchmarks/analysis/headline_chart.py) from the per-run values recomputed from the recorded runs ([`headline-numbers.json`](benchmarks/results/research-summary-1/headline-numbers.json)).</sub>

| | First come, first served | FairShot | |
|---|---|---|---|
| Simulated humans who got a booking | 18.8% | **27.7%** | +8.9 percentage points (+48% relative) |
| Simulated sniper bots who got a booking | 100% | **28.5%** | −71.5 percentage points |
| Humans with 250 ms of simulated client delay | 10.5% | **28.9%** | +18.8 percentage points ¹ |
| Median wait until a confirmed booking | **5 s** | 157 s | the price of the queue |
| Seats sold if customers leave after one minute | **500** | 2 | the queue fails without patience |

The first four rows apply when customers wait up to ten minutes. Both policies then sell all 500 seats. The delays are added in the simulated client;
they are not measured network latency. All measurements predate the fix for the C9 deadlock ([limits](#results-and-trade-offs)).

**FairShot reduces the advantage of speed. It does not detect bots, and a person with many accounts still has many chances.** Details:
[research summary](docs/research-summary.md).

<sub>¹ Median of the paired differences, which can deviate from the difference of the two medians. Humans with 20 ms of delay show no consistent improvement.</sub>

**Contents:** [How it works](#how-it-works) · [Architecture](#architecture) · [Results and trade-offs](#results-and-trade-offs) ·
[Run it](#run-it-locally) · [Screenshots](docs/visa-demo.md#the-flow-in-pictures) · [Tests](#tests) · [Documentation](#documentation) · [Background](#background)

## How it works

```mermaid
flowchart TB
    subgraph FAIR["FairShot"]
        direction TB
        Q1["Join the queue, one entry per account"] --> Q2["Random draw when the window closes"]
        Q2 --> Q3["Admission in rank order, at most 10 at a time"]
        Q3 --> Q4["Hold"]
        Q4 --> Q5["Pay and book"]
        Q4 -->|"hold ends unpaid"| Q6["Exclusive offer to the next in line"]
        Q6 -->|"accepted"| Q4
        Q6 -->|"expired: next person"| Q6
    end
    subgraph FCFS["First come, first served"]
        direction TB
        F1["Everyone requests a seat at once"] --> F2{"Seat still free?"}
        F2 -->|"first request wins"| F3["Hold"]
        F2 -->|"too late"| F4["Try another seat"]
        F4 --> F2
        F3 --> F5["Pay and book"]
        F3 -->|"hold ends unpaid"| F6["Free again: the next request takes it"]
        F6 --> F2
    end
```

- **The draw covers the opening window only.** Within it, joining early gives no better rank. Later arrivals queue behind the draw in arrival order.
- **Admissions are scarce and short-lived.** Each allows one seat, has an unpredictable ID and expires after 120 s. It is used up in the same database
  transaction that creates the hold.
- **The old race is still there.** Sales without a queue stay first come, first served, which is the baseline of the benchmarks.

The visa pages and the original movie pages use the same engine, so code and benchmarks speak of *seats* and *showtimes*. The rules are in the
[fairness model](docs/fairness-model.md).

## Architecture

A modular monolith: Java 21 and Spring Boot 3.5, PostgreSQL 16, React 19 with TypeScript. Everything runs in Docker Compose.

```mermaid
flowchart LR
    U["Browser<br/>React app"] --> N["nginx<br/>static files, /api proxy"]
    N --> API
    subgraph API["Spring Boot application"]
        direction TB
        V["visa, catalog, theater, admin<br/>appointments, movies, schedules"]
        A["admission<br/>queue, draw, ranks"]
        B["booking<br/>holds, offers, bookings"]
        S["allocator, every second<br/>draw, admissions, expiry, offers"]
        P["payment<br/>simulated provider"]
        V --> B
        S --> A
        S --> B
        B --> A
        B --> P
    end
    API --> DB[("PostgreSQL<br/>seats, queue, offers,<br/>bookings, payments")]
    K["k6 benchmark<br/>simulated participants"] -.->|"separate benchmark stack"| N
```

- **PostgreSQL is the only authority** for seats, queue, admissions and offers, so using an admission and creating a hold is one transaction.
- **One global lock order** (showtime, queue, entries, holds, seats) with bounded waits. All known ordering conflicts are resolved and covered by tests, including
  the deadlock the benchmarks exposed ([C9](docs/fairness-model.md#73-ordering-conflicts-with-existing-transactions)).
- **The allocator affects only speed, not correctness.** Expiry is checked again under lock, so a late pass can delay a seat but never give it to two people.

### From admission to booking

```mermaid
flowchart TB
    W["Waiting in the queue"] -->|"draw, then rank order"| A["Admitted: choose a seat<br/>within 120 s"]
    W -->|"a seat comes back"| O["Exclusive offer: accept<br/>within 60 s"]
    A --> H["Seat held"]
    O --> H
    A -->|"time runs out"| L["Turn forfeited"]
    O -->|"time runs out"| L
    H -->|"expires or is released"| R["Seat goes to the next in line"]
    H -->|"pay"| P{"Payment result"}
    P -->|"declined, can retry"| H
    P -->|"timeout"| U["Outcome unknown,<br/>looked up later"]
    U --> P
    P -->|"charged"| V{"Hold still valid?"}
    V -->|"yes"| K["Booked"]
    V -->|"no"| X["Charge voided, no booking"]
```

A simplified view of one customer's turn. An expired hold never becomes a booking: a late charge is voided. A timeout is never treated as a decline; its outcome is
looked up when the client asks again. The payment provider is never called inside a database transaction.

### What happens to a seat that comes back

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> HELD : admitted customer
    HELD --> BOOKED : paid
    HELD --> RELEASED : hold expires or is released
    RELEASED --> OFFERED : next eligible customer, 60 s
    OFFERED --> HELD : offer accepted
    OFFERED --> RELEASED : offer expires
    RELEASED --> AVAILABLE : nobody is eligible
    BOOKED --> [*]
```

Only the customer who owns the offer can take an `OFFERED` seat. Nobody can take a `RELEASED` seat directly, not even with an admission.

**Scope:** this covers temporary holds that expire or that the customer releases before paying. Confirmed appointments are final: an applicant cannot
cancel one, so FairShot does not yet reallocate cancelled appointments.

## Results and trade-offs

![Booking success of simulated snipers and humans by network delay, for both policies and both patience conditions](benchmarks/results/comparison-1/figures/2-success-by-delay.png)

| Question | Answer from the measurements |
|---|---|
| Does speed still decide? | With patient customers, hardly: success is 27% to 29% at every tested delay. Under FCFS it falls from 26.2% at 20 ms to 10.5% at 250 ms. |
| What does it cost customers? | Waiting. The median buyer needs 157 s instead of 5 s, because at most ten are admitted at a time. |
| What does it cost the system? | 2.3 to 3.1 times as many requests per run in total, because customers poll their place. |
| When does it fail? | When customers leave. With one minute of patience or less, FairShot sold at most 3 of 500 seats. Absent customers block the admission slots. |
| What about many accounts? | Not solved. With 100 accounts among 2,000 other customers, one person is about 81 times as likely as another to get one of the first 10 places in the draw. |

**Read the numbers with these limits in mind:**

- **Simulated participants are not real users.** Humans and bots are scripts with fixed behavior. Nothing here shows how long real applicants would wait or how real bots
  would adapt.
- **One account per person is assumed** in the booking results. FairShot does not verify identity. The figure for many accounts comes from an offline simulation of the draw; it
  describes ranks, not bookings.
- **The measurements predate a fix.** They exposed a deadlock (C9) that could stall requests for about a second. It is fixed and tested, but the full-scale
  benchmarks were not repeated, so they describe the version before the fix.
- **One machine, one demand level.** The benchmarks used a proxy that reuses connections. The regular one does not and is limited to about 470 requests per second.
- **Fair has more than one meaning.** FairShot gives up strict arrival order on purpose. Whoever came first and loses the draw may disagree.

More: [research summary](docs/research-summary.md) · [all results](docs/comparison-results.md) · [many accounts](docs/account-multiplicity-results.md) ·
[threat model](docs/threat-model.md) · [methodology](docs/benchmark-methodology.md)

## Run it locally

You need Docker with Compose v2 and, for the demo commands, Node 22.18 or newer.

```bash
git clone https://github.com/nikhilramakrishna3005/fairshot.git && cd fairshot
cp .env.example .env
scripts/visa-demo.sh up                              # build and start on http://localhost:3977
scripts/visa-demo.sh release --units 1 --window 90   # one slot, 90 s to register
```

The last command prints a link. To see the queue at work:

1. Open the link in a normal and in a private window. Sign in as `alice` / `alice-demo-pass` and as `bob` / `bob-demo-pass`.
2. Click **Join the waiting room** in both. When registration closes, the draw admits one of them.
3. In the admitted window, reserve the interview slot, then click **Release appointment and go back**.
4. The other window gets an exclusive offer. Accept it and pay with the simulated card.

`scripts/visa-demo.sh down` removes the demo and its data. The full walkthrough is in [`docs/visa-demo.md`](docs/visa-demo.md).

<details>
<summary><b>Main stack, demo accounts and troubleshooting</b></summary>

**Main stack** on <http://localhost:3000>, with the movie pages under `/movies` (the visa pages do not link to them):

```bash
docker compose up --build -d --wait
docker compose down        # add -v to delete its database too
```

It also publishes PostgreSQL on port 5432. If that port or 3000 is in use, for example by a local PostgreSQL, change `POSTGRES_HOST_PORT` or
`FRONTEND_HOST_PORT` in `.env`. The demo, test and benchmark stacks use their own ports and databases ([details](docs/compose-projects.md)).

**Demo accounts** are fictional, public and for local use only:

| Username | Password | Role |
|---|---|---|
| `alice` | `alice-demo-pass` | Customer |
| `bob` | `bob-demo-pass` | Customer |
| `e2e.alice` | `e2e-alice-demo-pass` | Customer (used by Playwright) |
| `e2e.bob` | `e2e-bob-demo-pass` | Customer (used by Playwright) |
| `admin.dallas` | `dallas-admin-demo` | Theater admin, Starlight Cinemas Downtown |
| `admin.houston` | `houston-admin-demo` | Theater admin, Bayou Picture House |

Sign-in is HTTP Basic over plain HTTP on this computer. A real deployment would need HTTPS and real identity management. Payments are simulated.

**Development setup:** `scripts/setup-macos.sh` (macOS) or `scripts/setup-dev-env.sh` (Ubuntu) prepares the tools for tests and benchmarks. Known problems in cloud VMs are in
the [development log](docs/development-log.md#6-environment-notes).

</details>

## Tests

| Suite | Passed | Covers |
|---|---|---|
| Backend unit | 83 | Draw, expiry and state rules |
| Backend integration | 295 | Real PostgreSQL through Testcontainers, including races for one seat, admission or offer |
| Frontend unit | 128 | API client, payment outcomes, queue and reservation states |
| Playwright | 28 | Browser flows, including queue, offer, release and checkout |
| Benchmark tools (Python) | 153 | Metrics, checks, plans and published tables |

All recorded on 2026-12-20 with no failures and none skipped, in two runs: backend in Task 09C.3 (the last backend change), frontend,
Playwright and Python in Task 11. Details: [test strategy](docs/test-strategy.md#latest-recorded-runs). All but the Python
tests run with one command:

```bash
scripts/e2e-stack.sh up && ./run-tests.sh      # needs JDK 21+ and Node 22.18+
```

## Documentation

| Start here | |
|---|---|
| [Research summary](docs/research-summary.md) | Questions, method, results and limitations in one document |
| [Fairness model](docs/fairness-model.md) | Rules of the queue, seat states, lock order |
| [Threat model](docs/threat-model.md) | What FairShot protects against, and what it does not |
| [Benchmark methodology](docs/benchmark-methodology.md) | Metrics, workloads and how both policies are compared |

<details>
<summary><b>All documents</b></summary>

| Document | Contents |
|---|---|
| [Comparison results](docs/comparison-results.md) | All measurements, lock contention, the C9 deadlock |
| [Comparison experiment](docs/comparison-experiment.md) | Conditions, fixed settings, validity checks, commands |
| [Account multiplicity](docs/account-multiplicity-results.md) | What one person gains in the draw with many accounts |
| [FCFS baseline](docs/fcfs-baseline-results.md) | The first baseline measurement |
| [Benchmark environment](docs/benchmark-environment.md) | Isolated stack, synthetic data, invariant checker |
| [Visa demo](docs/visa-demo.md), [Compose projects](docs/compose-projects.md), [sample data](docs/sample-data.md) | Running the stacks |
| [Architecture](docs/architecture.md), [data model](docs/data-model.md), [API](docs/api.md), [test strategy](docs/test-strategy.md) | The booking system FairShot builds on, and its interfaces |
| [Decision records](docs/decisions/) | Why PostgreSQL and k6; why no Redis, Kafka or Solr |
| [Implementation plan](docs/fairshot-implementation-plan.md), [development log](docs/development-log.md) | Plan, status by task, recorded test runs |
| [AI workflow](docs/ai-workflow.md), [agent rules](AGENTS.md) | How AI assistance is directed and reviewed |
| [Product scope](docs/product-scope.md), [requirements](docs/requirements-checklist.md), [deferred scope](docs/deferred-scope.md), [original plan](docs/implementation-plan.md) | Cinéva's original assessment (historical) |

</details>

## Background

FairShot builds on **Cinéva**, a previously developed full-stack movie reservation system. Cinéva contributed the safe seat holds, simulated
payments and the movie pages; FairShot added the queue, protected release, exclusive offers, visa pages and the experiments. Its Git history is preserved here.

The project is **human-directed and AI-assisted**. The owner sets each task, makes the design decisions, reviews every pull request and decides what is merged. AI coding
agents draft most of the code, tests and documents under [written rules](AGENTS.md) and report what they ran. The [AI workflow](docs/ai-workflow.md) records mistakes and how they
were caught.
