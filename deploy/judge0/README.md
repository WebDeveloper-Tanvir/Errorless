# Errorless execution service (Judge0 CE)

Compiled and server-side languages (C, C++, Java, C#, Go, Rust, PHP, Ruby, Kotlin, Swift, Dart, R, Perl, Bash, SQL, Lua, Scala, Haskell, Objective-C, Fortran, Pascal, COBOL, Clojure, Elixir, Erlang, F#, Visual Basic, Assembly) run here. HTML, CSS, JavaScript, TypeScript and Python run in the user's browser and never reach this service.

Users install nothing and configure nothing: Errorless operates this service and the Next.js app holds the credentials.

## What you must provide

Judge0 needs **privileged Docker containers** and **cgroup v1** (its `isolate` sandbox). Serverless platforms (Vercel, Netlify) and most PaaS containers cannot run it. Options:

1. A Linux VPS you control (recommended): 4+ vCPU, 8+ GB RAM, Docker + Compose, a DNS name pointing at it. Ubuntu 20.04, or a newer distro booted with `systemd.unified_cgroup_hierarchy=0` (cgroup v1).
2. A hosted Judge0 (e.g. Judge0 on RapidAPI, or Judge0's managed offering): set `EXEC_SERVICE_FLAVOR=rapidapi` and use its URL and key. You give up control of limits and network policy.

## Deploy (VPS)

```bash
cd deploy/judge0
cp judge0.conf.example judge0.conf     # edit: set AUTHN_TOKEN, REDIS_PASSWORD, POSTGRES_PASSWORD
export EXEC_DOMAIN=exec.yourdomain.com # DNS A record must already point here
docker compose up -d
curl -s https://$EXEC_DOMAIN/about -H "X-Auth-Token: <AUTHN_TOKEN>"   # -> {"version":"1.13.1",...}
```

Firewall: expose only 80 and 443. Do not publish Judge0's port 2358.

## Connect Errorless

Set these on the Next.js deployment (server-side only; never `NEXT_PUBLIC_`):

| Variable | Value |
|---|---|
| `EXEC_SERVICE_URL` | `https://exec.yourdomain.com` |
| `EXEC_SERVICE_KEY` | the `AUTHN_TOKEN` |
| `EXEC_SERVICE_AUTH_HEADER` | `X-Auth-Token` (default; match `AUTHN_HEADER`) |
| `EXEC_SERVICE_FLAVOR` | `self-hosted` (default) or `rapidapi` |
| `EXEC_MAX_CONCURRENT` | optional, runs in flight per app instance (default 8) |
| `EXEC_MAX_PER_USER` | optional, concurrent runs per user (default 2) |
| `EXEC_ALLOW_INSECURE` | `true` only to allow `http://` on a private network in production |

Then check: `GET https://<your-app>/api/ide/health` returns **200 with `"enabled": true`** only when the service answered `/about` and `/languages`. The IDE enables compiled languages from that same check; until it succeeds the terminal says execution is unavailable and why.

## Operating it

- **Languages**: installed languages are read live from `/languages`; `/api/ide/languages` (signed in) or the terminal command `languages` shows what is available. A language missing from your Judge0 build is shown as not installed, never faked.
- **Monitoring**: poll `/api/ide/health` (it is cached ~15 s and exposes no secrets) from your uptime monitor. The app logs one JSON line per run (`svc:"ide-exec"`: language, outcome, status id, duration; never code, input or output) and per failure (`code`). Watch `docker compose logs worker` for sandbox errors.
- **Scaling**: CPU-bound. Raise `COUNT` up to about the core count, then add worker VMs pointing at the same Redis/Postgres, or run several stacks and put a load balancer in front. `MAX_QUEUE_SIZE` bounds waiting; users see "busy" instead of hanging. App-side limits (rate limit, per-user and global concurrency) are per Next.js instance.
- **Updating**: Judge0 releases fix sandbox escapes. Track https://github.com/judge0/judge0/releases and never run below 1.13.1; `/api/ide/health` reports a warning on older versions.
- **Cleanup**: set `ENABLE_SUBMISSION_DELETE=true` and prune old rows periodically (Errorless deletes cancelled submissions; finished ones accumulate in Postgres).

## Limits that apply (set by Errorless per run, bounded by judge0.conf)

CPU 5 s, wall 10 s, memory 256 MB, 1 MB files, network off, source 100 KB per file / 300 KB total, stdin 64 KB, 20 files. Stop cancels the wait and deletes the submission; the sandbox job itself ends at its wall limit because Judge0 has no kill call.
