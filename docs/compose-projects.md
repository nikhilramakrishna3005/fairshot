# Docker Compose projects

Docker Compose groups containers, networks and volumes by **project name**. Each FairShot stack has
its own, so no stack can start, stop or delete another's resources.

| Stack | Project | Started with | Database volume | Default ports (app, PostgreSQL) |
|---|---|---|---|---|
| Main (demos, manual use) | `fairshot` | `docker compose up` | `fairshot_postgres-data` | 3000, 5432 |
| Benchmark | `fairshot-bench` | `benchmarks/bench-env.sh up` | `fairshot-bench_postgres-data` | 3100, 5433 |
| Playwright | `fairshot-e2e` | `scripts/e2e-stack.sh up` | `fairshot-e2e_postgres-data` | 3200, 5434 |
| Visa demo | `fairshot-demo` | `scripts/visa-demo.sh up` | `fairshot-demo_postgres-data` | 3977, 5977 |

`benchmarks/tests/test_compose_projects.py` checks these names by resolving the real configuration
that each script passes to Docker Compose.

- **The original Cinéva checkout uses `movie-booking`.** So did FairShot's main stack until Task
  09A.1, which meant the two shared containers and a database volume.
- **Do not set `COMPOSE_PROJECT_NAME`** in your shell or `.env`. It overrides the name in
  `docker-compose.yml`, so `COMPOSE_PROJECT_NAME=movie-booking` would point the main stack at
  Cinéva's data again. The benchmark scripts refuse to run with a different value, and the
  Playwright and visa demo scripts always pass their own name.
- **Ports are still shared by default.** Cinéva's main stack also uses 3000 and 5432. If a port is
  taken, Docker refuses to start the container and no data is affected; set `FRONTEND_HOST_PORT`
  and `POSTGRES_HOST_PORT` in `.env` to run both.

## If you ran FairShot before the rename

The main stack now starts with a **new, empty database**. Nothing was moved or deleted: the old
containers and the volume `movie-booking_postgres-data` are still there, and FairShot no longer
uses them.

**Decide whose data it is first.** If you have ever run the original Cinéva project on this
machine, treat the old volume as Cinéva's. If you ran both, it can hold data from both, and FairShot
may have applied its newer migrations to it. These read-only commands show which checkout created
the containers:

```bash
docker compose ls -a
docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' movie-booking-postgres-1
```

This names only the checkout that created the *current* containers; it does not prove that the other
never used the volume.

**Option 1: leave it alone (recommended).** The old volume only takes disk space. Seeded movies,
showtimes and demo users are recreated in the new database; only bookings you made are missing.

**Option 2: copy old FairShot data into the new project.** This reads the old database and never
changes its contents. Use it only for data you know is FairShot's, with no Cinéva or FairShot main
stack running. Values below are the `.env.example` defaults.

```bash
# 1. Export from the old database, then stop it again.
docker start movie-booking-postgres-1
until docker exec movie-booking-postgres-1 pg_isready -q -U movie_booking -d movie_booking; do sleep 1; done
docker exec movie-booking-postgres-1 pg_dump -U movie_booking -d movie_booking -Fc > old-fairshot.dump
docker stop movie-booking-postgres-1

# 2. Restore into the new project's EMPTY database, before its backend has ever started.
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U movie_booking -d movie_booking --no-owner --exit-on-error < old-fairshot.dump

# 3. Start everything; Flyway applies any newer migrations to the copy.
docker compose up --build -d --wait
```

If the new backend has already started, its database is not empty and step 2 stops with an error. To
begin again, `docker compose down -v` in the FairShot checkout deletes only the `fairshot` volume;
confirm the name first with `docker compose config --volumes` and `docker compose config | head -1`.
Keep the dump out of Git and delete it when you are done.

**Option 3: delete the old data.** Only if you are certain that neither Cinéva nor anything else
needs it, and after making a dump as in option 2. Deletion cannot be undone, so FairShot's scripts
and documentation never do it for you. Avoid `docker volume prune` and `docker system prune
--volumes`, which can also remove other projects' volumes.
