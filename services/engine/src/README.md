# Engine
The always-on service: closes auctions, runs the schedule, works through the
outbox, and streams live prices. Start it with `npm run dev:engine`. Several
instances can share one database; give each its own `ENGINE_INSTANCE_ID`.
