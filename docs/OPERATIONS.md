# Running it for real

## What to host

One image (`Dockerfile`) runs both parts. They share one PostgreSQL 16 database.

| Part | Command | Port | How many |
| --- | --- | --- | --- |
| App | `npm run docker-start` (also updates the tables) | `PORT`, 3000 by default | 1 or more |
| Engine | `npm run start:engine` | `ENGINE_PORT`, 3001 by default | 2, each with its own `ENGINE_INSTANCE_ID` |

- Both need the variables in `.env.example`, with the same `ENCRYPTION_KEY`. Losing that key means every saved Discord
  address, webhook secret and WooCommerce key must be entered again.
- `ENGINE_PUBLIC_URL` is https and reachable by shoppers' browsers. Live prices are one long answer (server-sent
  events), so turn off response buffering in front of `/sse/`.
- Leave `ALLOW_PRIVATE_WEBHOOKS` and `BILLING_TEST` empty.
- Use managed PostgreSQL with point-in-time recovery. Bids cannot be recreated from anywhere else.
- Each process opens up to `connection_limit` connections (a parameter of `DATABASE_URL`), and each engine one more.
- Deploy engines one at a time. On SIGTERM an engine finishes what it is doing; the other keeps closing lots.

## Watching it

- Point an outside monitor at `https://<engine>/health`: 200 when an engine is at work, 503 when not.
- `https://<engine>/status` is a page for merchants: up or down, how late lots closed, incidents. Its title is `STATUS_PAGE_TITLE`.
- A lot more than 30 seconds late opens an incident and emails the merchant.
- A job that keeps failing is tried again with growing pauses, then marked `DEAD` in `OutboxJob` with the reason in
  `lastError`, and the merchant is told. Set its status to `PENDING` and `attempts` to 0 to run it again.

## Load test

500 bidders, 50 lots that end within the same minute, two engines. It needs [k6](https://grafana.com/docs/k6/), a
finished `npm run build`, and an empty local database whose name ends in `_load`:

```bash
psql -c 'create database auctions_load'
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/auctions_load
npm run db:migrate:deploy && npm run build
node tests/load/run.ts
```

It prints PASS or FAIL for each target of BUILD_SPEC section 15. Result of 2026-12-23, everything on one Apple laptop with
10 cores, about 5,800 bid requests:

| Target | Result |
| --- | --- |
| Bid p95 under 300 ms | 8 ms (slowest 120 ms) |
| No bid lost or stored twice | 0 and 0 |
| Close lag p95 under 2 s | 477 ms |
| Final price on every screen within 1 s | 2,500 of 2,500, slowest 17 ms |

There was no real network in between, so repeat it on the real hosting before launch.
