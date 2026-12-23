# Database
The shared Prisma client, PostgreSQL schema and every transaction that changes
auction data. The app and the engine both call these functions, so the rules
exist once. Every change to a lot starts with a row lock (`lockAuction`), uses
the database clock (`dbNow`), and queues side effects in the outbox.
