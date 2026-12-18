#!/usr/bin/env python3
"""Records what a run executed on: images with digests, Docker VM, versions, database settings and the
offset between this host's clock and the database's. Read-only. Prints JSON."""

import argparse
import json
import statistics
import subprocess
import time


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip()


def containers(project):
    rows = docker("ps", "--filter", f"label=com.docker.compose.project={project}", "--format",
                  '{{.Label "com.docker.compose.service"}} {{.ID}}').splitlines()
    return dict(row.split() for row in rows)


def image(container):
    name, image_id = docker("inspect", "--format", "{{.Config.Image}} {{.Image}}", container).split()
    details = json.loads(docker("image", "inspect", image_id))[0]
    return {"name": name, "id": image_id, "repo_digests": details.get("RepoDigests") or [],
            "platform": f"{details['Os']}/{details['Architecture']}", "created": details["Created"]}


def clock_offset(container, user, database, samples=21):
    """Database clock minus host clock in ms, from the round trips with the least delay."""
    process = subprocess.Popen(["docker", "exec", "-i", container, "psql", "-X", "-q", "-At", "-U", user, "-d", database],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    measured = []
    for _ in range(samples):
        sent = time.time() * 1000
        process.stdin.write("SELECT extract(epoch FROM clock_timestamp()) * 1000;\n")
        process.stdin.flush()
        remote = float(process.stdout.readline())
        received = time.time() * 1000
        measured.append((received - sent, remote - (sent + received) / 2))
    process.stdin.close()
    process.wait(timeout=10)
    best = sorted(measured)[:5]
    return {"offset_ms": round(statistics.median(o for _, o in best), 2), "uncertainty_ms": round(best[-1][0] / 2, 2)}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--project", required=True)
    parser.add_argument("--user", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--clock-only", action="store_true", help="only the clock offset, for the check after the load")
    args = parser.parse_args()
    running = containers(args.project)
    if args.clock_only:
        print(json.dumps(clock_offset(running["postgres"], args.user, args.database)))
        return
    info = json.loads(docker("info", "--format", "{{json .}}"))
    settings = ["server_version", "shared_buffers", "max_connections", "work_mem", "synchronous_commit", "fsync"]
    values = docker("exec", running["postgres"], "psql", "-X", "-At", "-F", "=", "-U", args.user, "-d", args.database, "-c",
                    "SELECT name, current_setting(name) FROM unnest(ARRAY['" + "','".join(settings) + "']) AS name")
    java = subprocess.run(["docker", "exec", running["backend"], "java", "-version"], check=True, capture_output=True, text=True)
    print(json.dumps({
        "images": {service: image(container) for service, container in sorted(running.items())},
        "docker": {"server_version": info["ServerVersion"], "os": info["OperatingSystem"], "kernel": info["KernelVersion"],
                   "architecture": info["Architecture"], "vm_cpus": info["NCPU"], "vm_memory_bytes": info["MemTotal"]},
        "postgres": dict(line.split("=", 1) for line in values.splitlines()),
        "java": java.stderr.splitlines()[0],
        "other_running_containers": len(docker("ps", "-q").split()) - len(running),
        "database_clock": clock_offset(running["postgres"], args.user, args.database),
    }))


if __name__ == "__main__":
    main()
