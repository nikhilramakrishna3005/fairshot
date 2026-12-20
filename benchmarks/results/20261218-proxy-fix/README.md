# Proxy load test after the fix, 2026-12-18

75 s of anonymous seat-map reads, the load that reproduced the failure in `pilot-1/diagnostics`. Before: one backend
connection per request. After: `benchmarks/nginx/default.conf`.

| | Before, 700/s | After, 700/s | After, 1,500/s requested |
|---|---|---|---|
| Requests completed | 50,107 | 52,374 | 89,628 (1,192/s) |
| Failed | 16,225 (32%) | 0 | 0 |
| Backend connections opened | about one per request | 828 | 1,655 |
| Most ports waiting (`tw`) | 28,238 | 1,233 | 1,093 |

At 1,500/s the application itself was the limit: requests became slower, and k6 left out 22,873 it could not start.
