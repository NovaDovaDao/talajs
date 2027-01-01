# Spec Delta

## Purpose

Requests that one Worker instance handles at the same time must not use the database work of each
other, so that no request fails, waits without end, or keeps a lock because of a different request.

Terms in this specification:

- **Request:** one call of the Worker, with its own `TalaDb` from `createDb()`.
- **Both drivers:** `pg` and `neon`.
- **No answer:** no response 4 seconds after the request started.
- **Lock that stays:** a database session in the state `idle in transaction` for more than 3 seconds.

## ADDED Requirements

### Requirement: Each request sends its own queries
Each query SHALL be sent by the request that made it, on the connection of that request. This SHALL
apply to both drivers, to `client` and `forTenant()`, and to reads, writes and transactions.

#### Scenario: A1 Reads at the same time
- **WHEN** 2 requests, and then 3 requests, each call `findUnique` in the same tick
- **THEN** each request sends one query, on its own connection

#### Scenario: A2 Reads of a business at the same time
- **WHEN** 2 and 3 requests each call `forTenant(id).order.findUnique` in the same tick
- **THEN** each request sends one query, on its own connection

#### Scenario: A3 Transactions at the same time
- **WHEN** 2 and 3 requests each run a transaction with `findFirst` and `updateMany` in the same tick
- **THEN** each request sends all its queries itself, on its own connection

#### Scenario: A4 Transactions from a list
- **WHEN** 2 requests each call `$transaction([...])` with 2 queries in the same tick
- **THEN** the two transactions complete
- **AND** each request sends its own 2 queries

### Requirement: Order changes at the same time all succeed
When one Worker instance gets changes of different orders at the same time, each change SHALL get an
answer with status 200, and no lock SHALL stay. This SHALL apply to both drivers.

#### Scenario: B1 Two order changes
- **WHEN** a local Worker gets 200 groups of 2 `PATCH` requests for different orders, with the database
  at 10 ms, first together and then within 200 ms
- **THEN** 0 requests fail, 0 requests get no answer, and 0 locks stay

#### Scenario: B2 Three order changes
- **WHEN** the same Worker gets 136 groups of 3 `PATCH` requests in the same two ways
- **THEN** 0 requests fail, 0 requests get no answer, and 0 locks stay

#### Scenario: B3 The normal test run includes order changes
- **WHEN** `pnpm --filter @talajs/example-worker test` runs
- **THEN** it sends groups of 2 and 3 order changes at the same time to the example Worker in workerd
- **AND** it fails if a request fails or gets no answer, or if a lock stays

### Requirement: A customer who leaves does not affect other requests
A request that stops before its answer SHALL NOT make a different request fail or wait. This SHALL
apply to both drivers.

#### Scenario: C1 The connection of one request never answers
- **WHEN** requests A and B call `findUnique` in the same tick, and the connection of A never answers
- **THEN** B gets its answer

#### Scenario: C2 Customers leave early
- **WHEN** 100 customers of a local Worker each leave during a read or an order change, and two other
  requests follow immediately each time
- **THEN** 0 of these 200 requests fail or get no answer, and 0 locks stay

### Requirement: The CPU cost stays low
Requests with the same URL and driver SHALL share one Prisma client. The correction SHALL NOT increase
the CPU of a request by more than 20 %.

#### Scenario: D1 One Prisma client
- **WHEN** 3 requests call `createDb()` with the same URL and driver, and each makes a query
- **THEN** the Prisma client is constructed one time

#### Scenario: D2 CPU for each request
- **WHEN** the old and the new version each answer 300 order lists and 300 order changes, one after the
  other, in warm local Workers on the same computer
- **THEN** the mean CPU of the new version is not more than 1.2 times that of the old version

### Requirement: A different Prisma version is found
The Prisma packages of `@talajs/db` SHALL have one exact version. A Prisma client that Tala cannot use
SHALL cause a clear error.

#### Scenario: E1 The version is not exact
- **WHEN** a Prisma package in `packages/db/package.json` has a range such as `^7.10.1`, or a version
  that is different from the others, and `pnpm lint` runs
- **THEN** the command fails and names the package

#### Scenario: E2 A private part is absent
- **WHEN** `createDb()` uses a Prisma client that does not have the parts that Tala uses
- **THEN** it throws an error that tells the person to remove the override of `@prisma/client`

#### Scenario: E3 Prisma changes without an error
- **WHEN** Prisma keeps the private field but uses a different one, or uses one batch loader for all
  requests, and `pnpm --filter @talajs/db test` runs
- **THEN** the tests A1, A2, A3 and C1 fail

### Requirement: An application can update without a code change
An application with or without an interim change for this fault SHALL work after the update. The release
text SHALL tell which interim changes to remove, and when.

#### Scenario: F1 The interim change is still there
- **WHEN** scenario B2 runs with an application that gives each request that runs a different URL
- **THEN** 0 requests fail, 0 requests get no answer, and 0 locks stay

#### Scenario: F2 The release text
- **WHEN** a person reads the changeset
- **THEN** it says to update all `@talajs` packages together, to remove the interim change in the same
  deploy and not before, and to keep the database time limit
