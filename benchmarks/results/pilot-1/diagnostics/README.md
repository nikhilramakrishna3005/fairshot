# Proxy connection limit: diagnostic test, 2026-12-18 (not a pilot)

Run after the pilots stopped, on the same benchmark stack: 75 s of anonymous seat-map reads at 700 requests/s
(`proxy-ports.js`). `proxy-sockets.txt` is the proxy's `/proc/net/sockstat`, read every 10 s; `tw` counts closed
connections whose port is still reserved.

| Seconds | 0 | 10 | 20 | 30 | 40 | 50 | 60 | 70 |
|---|---|---|---|---|---|---|---|---|
| Status 200 | 5,941 | 6,839 | 6,852 | 6,901 | 1,702 | 123 | 3,571 | 1,953 |
| Status 502 | 0 | 0 | 0 | 87 | 5,183 | 6,895 | 3,254 | 806 |

nginx logged `connect() to 172.19.0.3:8080 failed (99: Address not available)` 16,225 times, exactly the number of 502
responses. The container's port range is 32768-60999 (28,232 ports), and `tw` levelled off at 28,238.
