#!/usr/bin/env bash
# Prepares a fresh Ubuntu VM (for example a Cursor Cloud Agent environment) to build, test and
# benchmark FairShot. Safe to run repeatedly: every step checks before it installs or starts.
#
# Usage: scripts/setup-dev-env.sh [--allow-docker-bridge-forwarding] [--skip-playwright]
#
# Host firewall policies are never changed. If containers cannot reach each other, the script
# stops and explains why. --allow-docker-bridge-forwarding then adds only the narrow rules that
# let containers on the same Docker bridge talk to each other, and prints each rule it adds.
set -euo pipefail

K6_VERSION="1.4.2"
NODE_MIN_MAJOR=22
NODE_MIN_MINOR=18
NETCHECK_IMAGE="busybox:1.37"
NETCHECK_NETWORK="fairshot-netcheck"
NETCHECK_SERVER="fairshot-netcheck-server"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ALLOW_BRIDGE_FORWARDING=false
SKIP_PLAYWRIGHT=false

for arg in "$@"; do
    case "$arg" in
        --allow-docker-bridge-forwarding) ALLOW_BRIDGE_FORWARDING=true ;;
        --skip-playwright) SKIP_PLAYWRIGHT=true ;;
        -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

log() { printf '[setup] %s\n' "$*"; }
fail() { printf '[setup] ERROR: %s\n' "$*" >&2; exit 1; }

APT_UPDATED=false
apt_install() {
    local missing=()
    for pkg in "$@"; do
        dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed" || missing+=("$pkg")
    done
    [ ${#missing[@]} -eq 0 ] && return 0
    if [ "$APT_UPDATED" = false ]; then
        sudo apt-get update -qq
        APT_UPDATED=true
    fi
    log "Installing ${missing[*]}"
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
}

[ "$(uname -s)" != Darwin ] || fail "this script is for Ubuntu; on macOS run scripts/setup-macos.sh"
command -v sudo >/dev/null || fail "sudo is required"
command -v apt-get >/dev/null || fail "this script supports Debian/Ubuntu (apt-get) only"
apt_install ca-certificates curl tar acl

# --- Java 21 (JDK) and the Maven wrapper -------------------------------------------------------
java_major() { javac -version 2>&1 | sed -E 's/^javac ([0-9]+).*/\1/'; }
if ! command -v javac >/dev/null || [ "$(java_major)" -lt 21 ]; then
    apt_install openjdk-21-jdk-headless
fi
[ "$(java_major)" -ge 21 ] || fail "JDK 21+ is required; found javac $(java_major)"
log "Resolving backend Maven dependencies (Maven wrapper)"
(cd "$ROOT/backend" && ./mvnw -B -q -ntp dependency:go-offline)

# --- Node and npm dependencies -----------------------------------------------------------------
node_ok() {
    command -v node >/dev/null || return 1
    local major minor
    IFS=. read -r major minor _ <<<"$(node -p 'process.versions.node')"
    [ "$major" -gt "$NODE_MIN_MAJOR" ] || { [ "$major" -eq "$NODE_MIN_MAJOR" ] && [ "$minor" -ge "$NODE_MIN_MINOR" ]; }
}
if ! node_ok; then
    log "Installing Node.js ${NODE_MIN_MAJOR}.x from NodeSource"
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_MIN_MAJOR}.x" | sudo -E bash - >/dev/null
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null
fi
node_ok || fail "Node.js ${NODE_MIN_MAJOR}.${NODE_MIN_MINOR}+ is required; found $(node -v 2>/dev/null || echo none)"

# npm ci only when package-lock.json changed since the last install.
LOCK_STAMP="$ROOT/frontend/node_modules/.fairshot-lock-sha256"
LOCK_SHA="$(sha256sum "$ROOT/frontend/package-lock.json" | cut -d' ' -f1)"
if [ ! -f "$LOCK_STAMP" ] || [ "$(cat "$LOCK_STAMP")" != "$LOCK_SHA" ]; then
    log "Installing frontend npm dependencies (npm ci)"
    (cd "$ROOT/frontend" && npm ci --no-audit --no-fund --loglevel=error)
    echo "$LOCK_SHA" > "$LOCK_STAMP"
fi

# --- PostgreSQL client ---------------------------------------------------------------------------
apt_install postgresql-client

# --- Python environment for the benchmark report generator ---------------------------------------
apt_install python3-venv
VENV="$ROOT/benchmarks/.venv"
REQ_STAMP="$VENV/.fairshot-requirements-sha256"
REQ_SHA="$(sha256sum "$ROOT/benchmarks/requirements.txt" | cut -d' ' -f1)"
if [ ! -x "$VENV/bin/python" ] || [ ! -f "$REQ_STAMP" ] || [ "$(cat "$REQ_STAMP")" != "$REQ_SHA" ]; then
    log "Installing benchmark report dependencies into benchmarks/.venv"
    python3 -m venv "$VENV"
    "$VENV/bin/pip" install -q --disable-pip-version-check -r "$ROOT/benchmarks/requirements.txt"
    echo "$REQ_SHA" > "$REQ_STAMP"
fi

# --- k6 (pinned, checksum-verified) ------------------------------------------------------------
if [ "$(k6 version 2>/dev/null | awk '{print $2}')" != "v${K6_VERSION}" ]; then
    log "Installing k6 v${K6_VERSION}"
    tmp="$(mktemp -d)"
    archive="k6-v${K6_VERSION}-linux-amd64.tar.gz"
    base="https://github.com/grafana/k6/releases/download/v${K6_VERSION}"
    curl -fsSL "$base/$archive" -o "$tmp/$archive"
    curl -fsSL "$base/k6-v${K6_VERSION}-checksums.txt" -o "$tmp/checksums.txt"
    (cd "$tmp" && grep " $archive\$" checksums.txt | sha256sum -c --quiet -) || fail "k6 checksum mismatch"
    tar -xzf "$tmp/$archive" -C "$tmp"
    sudo install -m 0755 "$tmp/k6-v${K6_VERSION}-linux-amd64/k6" /usr/local/bin/k6
    rm -rf "$tmp"
fi

# --- Docker Engine and Compose v2 ---------------------------------------------------------------
if ! command -v docker >/dev/null; then
    apt_install docker.io
fi
if ! docker compose version >/dev/null 2>&1; then
    apt_install docker-compose-v2
fi

if ! sudo docker info >/dev/null 2>&1; then
    if [ -d /run/systemd/system ]; then
        log "Starting Docker with systemd"
        sudo systemctl start docker
    else
        # No systemd (typical for cloud agent VMs): run dockerd in its own session so it outlives
        # this script and the shell that started it.
        log "Starting dockerd (log: /var/log/dockerd.log)"
        sudo sh -c 'setsid -f dockerd >>/var/log/dockerd.log 2>&1 </dev/null'
    fi
    for _ in $(seq 1 30); do
        sudo docker info >/dev/null 2>&1 && break
        sleep 1
    done
    sudo docker info >/dev/null 2>&1 || fail "dockerd did not start; see /var/log/dockerd.log or journalctl -u docker"
fi
if ! docker info >/dev/null 2>&1; then
    # Group membership applies to new logins; the ACL gives this user access now, without making
    # the socket world-writable.
    log "Granting $USER access to the Docker socket (docker group and a user ACL)"
    sudo groupadd -f docker
    sudo usermod -aG docker "$USER"
    sudo setfacl -m "u:$USER:rw" /var/run/docker.sock
fi
docker info >/dev/null 2>&1 || fail "cannot reach the Docker daemon as $USER"

# --- Container networking check -----------------------------------------------------------------
netcheck_cleanup() {
    docker rm -f "$NETCHECK_SERVER" >/dev/null 2>&1 || true
    docker network rm "$NETCHECK_NETWORK" >/dev/null 2>&1 || true
}

# Two containers on one user-defined bridge, as Compose creates: the client must reach the server
# by service name. This is the path the backend uses to reach PostgreSQL.
netcheck() {
    netcheck_cleanup
    docker image inspect "$NETCHECK_IMAGE" >/dev/null 2>&1 || docker pull -q "$NETCHECK_IMAGE" >/dev/null
    docker network create "$NETCHECK_NETWORK" >/dev/null
    docker run -d --name "$NETCHECK_SERVER" --network "$NETCHECK_NETWORK" "$NETCHECK_IMAGE" \
        sh -c 'while true; do echo fairshot-netcheck-ok | nc -l -p 8080; done' >/dev/null
    local reply=""
    for _ in 1 2 3 4 5; do
        reply="$(docker run --rm --network "$NETCHECK_NETWORK" "$NETCHECK_IMAGE" \
            sh -c "nc -w 3 $NETCHECK_SERVER 8080 </dev/null" 2>/dev/null || true)"
        [ "$reply" = "fairshot-netcheck-ok" ] && break
        sleep 1
    done
    netcheck_cleanup
    [ "$reply" = "fairshot-netcheck-ok" ]
}

# Each iptables backend whose FORWARD policy is DROP filters bridged container traffic when
# br_netfilter is active, even if Docker manages the other backend.
drop_policy_backends() {
    for ipt in iptables-legacy iptables-nft; do
        command -v "$ipt" >/dev/null || continue
        sudo "$ipt" -S FORWARD 2>/dev/null | grep -qx -- '-P FORWARD DROP' && echo "$ipt"
    done
    return 0
}

allow_bridge_forwarding() {
    local ipt="$1" rule
    for rule in "-i docker0 -o docker0 -j ACCEPT" "-i br-+ -o br-+ -j ACCEPT"; do
        # shellcheck disable=SC2086
        if ! sudo "$ipt" -C FORWARD $rule 2>/dev/null; then
            log "Adding to $ipt FORWARD: $rule"
            # shellcheck disable=SC2086
            sudo "$ipt" -I FORWARD 1 $rule
        fi
    done
}

log "Checking container-to-container networking"
if ! netcheck; then
    backends="$(drop_policy_backends)"
    if [ "$ALLOW_BRIDGE_FORWARDING" = true ] && [ -n "$backends" ]; then
        for ipt in $backends; do allow_bridge_forwarding "$ipt"; done
        netcheck || fail "containers still cannot reach each other after allowing bridge forwarding"
    else
        {
            echo "[setup] ERROR: containers on the same Docker network cannot reach each other."
            if [ -n "$backends" ]; then
                echo "[setup] FORWARD policy is DROP in: $(echo "$backends" | tr '\n' ' ')"
                echo "[setup] The policy was not changed. To allow only traffic between containers on"
                echo "[setup] the same Docker bridge, rerun with --allow-docker-bridge-forwarding."
                echo "[setup] It adds, per backend listed above:"
                echo "[setup]   -I FORWARD 1 -i docker0 -o docker0 -j ACCEPT"
                echo "[setup]   -I FORWARD 1 -i br-+ -o br-+ -j ACCEPT"
                echo "[setup] These rules are not persistent; rerun the script after a reboot."
            else
                echo "[setup] No FORWARD DROP policy was found; inspect Docker networking manually."
            fi
        } >&2
        exit 1
    fi
fi

# --- Playwright Chromium -------------------------------------------------------------------------
if [ "$SKIP_PLAYWRIGHT" = false ]; then
    if compgen -G "$HOME/.cache/ms-playwright/chromium-*" >/dev/null; then
        (cd "$ROOT/frontend" && npx playwright install chromium >/dev/null)
    else
        log "Installing Playwright Chromium and its system dependencies"
        (cd "$ROOT/frontend" && npx playwright install --with-deps chromium >/dev/null)
    fi
fi

log "Ready:"
log "  $(javac -version 2>&1)"
log "  Maven $(cd "$ROOT/backend" && ./mvnw -v 2>/dev/null | sed -nE 's/^Apache Maven ([0-9.]+).*/\1/p') (wrapper)"
log "  Node $(node -v), npm $(npm -v)"
log "  $(docker --version)"
log "  $(docker compose version)"
log "  $(psql --version)"
log "  k6 $(k6 version | awk '{print $2}')"
log "  $("$VENV/bin/python" --version) (benchmarks/.venv)"
if [ "$SKIP_PLAYWRIGHT" = false ]; then
    log "  Playwright $(cd "$ROOT/frontend" && npx playwright --version)"
fi
log "  Container networking: OK"
