# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A real-time chess game server built with NestJS 12 (TypeScript, ESM): auth
(including guest accounts), user profiles with per-category Glicko-2 ratings,
friends and direct messages, matchmaking, challenges to any player, and
fully rules-enforced games
(`chess.js` 1.4.0 - same version as the client) served over REST and a
Socket.IO gateway. It's the backend for the React Native app at
`../cchess` - see that repo's own CLAUDE.md for the client side.

Postgres via TypeORM, schema managed by real migrations
(`src/database/migrations`, `synchronize: false`) - see "Getting started" in
README for local role/database setup. `better-sqlite3` is still a dependency
for a planned dev-mode toggle (Postgres in prod, SQLite for quick local
dev/testing) that isn't wired up yet - don't assume it's dead weight to
delete, but don't assume anything currently uses it either.

Optional multi-process sharding across CPU cores (`src/cluster/`,
`CLUSTER_WORKERS` env var, off by default) - see Architecture below and
`scripts/load-test/load-test.mjs`'s own comments for how to exercise it.

## Commands

```bash
nvm use                  # Node 24.15.0 pinned in .nvmrc - this is independent of
                          # the frontend's Node 22 pin, not a typo
npm install

npm run start:dev        # watch mode, :3000, docs at /docs (Swagger; off in production unless SWAGGER=true)
npm run build             # tsc build via `nest build`

npm test                  # unit specs: src/**/*.spec.ts - no DB, no .env
npx vitest run src/games/clock.spec.ts            # a single file
npx vitest run -t "name of test or describe"      # filter by name

npm run test:e2e          # everything needing Postgres: test/**/*.e2e-spec.ts
                          # (cchess_be_test, see vitest.config.e2e.ts)
npm run test:e2e -- test/integration/games.service.e2e-spec.ts  # one file
npm run test:cov          # coverage

npm run lint               # oxlint --type-aware src/ test/
npm run format             # prettier --write

npm run migration:generate -- src/database/migrations/SomeName  # after an entity change
npm run migration:run      # build + apply pending migrations
npm run migration:revert   # build + roll back the last migration
npm run seed:run           # build + run pending seeders, recorded in `seeds` (bot_1-bot_5, password "password", for ../cchess's opponent)
npm run seed:generate -- src/database/seeds/SomeName  # new seeder - dev data only; prod data is a migration
                          # (scripts/seed-generate.mjs drops the template's `track = false`, so it's tracked)
```

The migration scripts run `node --env-file=.env node_modules/typeorm/cli.js
migration:x -d dist/database/data-source.js` directly against the compiled
CLI entry point, not through the `typeorm` bin - Node's `--env-file` can't
be passed via `NODE_OPTIONS`
(`process.allowedNodeEnvironmentFlags.has('--env-file')` is `false`), so it
has to go straight to the `node` invocation, which means resolving past the
bin's shebang wrapper to `node_modules/typeorm/cli.js` itself. They also
avoid `typeorm-ts-node-esm`, which needs `ts-node` - a dependency this
project deliberately doesn't have (it's `nest build` + `node dist/...`
everywhere else). This means `migration:generate` only sees changes that
have been built - already wired to `npm run build &&` for that reason, but
keep it in mind if you ever invoke the CLI yourself.

`data-source.ts` (the CLI's own `DataSource`, outside Nest's DI) has no
fallback env defaults - `requireEnv()` (`src/common/require-env.ts`) throws
if `.env` is missing any connection var, rather than silently migrating
against a guessed-at database. Its `entities` option is also a glob
(`dist/**/*.entity.js`) instead of a manually maintained class list - safe
here specifically because this file only ever runs against freshly-built
`dist/` (via the `build &&` above). `app.module.ts` keeps an explicit class
list instead: it's also loaded straight from `src/*.ts` by the e2e suite,
and a glob there does a raw Node `import()` that bypasses vitest's TS
transform and breaks on non-compiled files.

Every table has `createdAt`, `updatedAt` and `deletedAt` (`timestamptz`,
`@CreateDateColumn`/`@UpdateDateColumn`/`@DeleteDateColumn`), and rows are
soft-deleted (`softDelete`). An upsert that brings a row back sets
`deletedAt: null`, as `bookmarks.service.ts` does. `softDelete` doesn't add
`deletedAt IS NULL` to its own criteria: put it there when `affected` decides
something, as the daily seek claim does. Raw SQL has to filter on `deletedAt`
itself. Repository finds skip soft-deleted rows on their own.

Deleting an account (`AccountDeletionService`, `src/account/`) follows
it too: personal data is soft-deleted, and the user row anonymised rather
than deleted so its games keep a player (docs/features.md, "Deleting an
account"). Erasing it for good is a purge's job, not yet written.

Migrations are written with `queryRunner`'s schema methods (`createTable`,
`addColumn`, `createIndex`, `createForeignKey`, ...), naming their
constraints and indexes, and move data with `queryRunner.manager`'s query
builder - not raw SQL through `queryRunner.query`.

The app never runs migrations itself (`migrationsRun: false`): a deploy runs
them before it starts, dev runs `npm run migration:run`, and the e2e suite's
global setup (`vitest.global-setup.e2e.ts`) runs them on the test database,
from `dist/` - so build first. Booting on a database with some pending only
warns (`src/database/pending-migrations.ts`). Check drift with
`migration:generate -- <path> --dryrun`, never by generating a throwaway
migration.

The explorer's lichess client (`LichessExplorerClient`) and the mailer
(`ResendMailer`) are the only code that reaches outside the server. Tests never reach lichess:
`LICHESS_TOKEN` is blanked and `EXPLORER_MAINTENANCE=false` in both vitest
configs, and the e2e swaps the client for a fake (`createTestApp`'s
`configure`). The lichess queue restores its learned state
(`lichess_fetch_state`) on boot - before `createTestApp` empties the
tables - so the explorer e2e reads it again afterwards
(`startQueueAfresh`). Every request to lichess goes through `LichessFetcherService`,
never the client directly, so the one-at-a-time queue holds.

`LOG_LEVEL` (default `log`) is the least severe level the Nest logger
shows, and every one above it (`src/common/log-levels.ts` - Nest itself
takes a list). It's read from the environment in `main.ts`, since the
logger is given before `ConfigService` exists. Routine passes (the
sweepers' every-minute checks) log at `debug`, and a line per item of a
long job (each explorer position fetched) at `verbose`. The cluster
primary writes with `console`, unaffected. `LOG_FORMAT=json` makes the
logger write a JSON object a line, uncoloured, for a log store to read.

There's no `lint:fix` - oxlint's type-aware mode here is check-only; fix
flagged issues by hand.

## Architecture

Each domain is its own Nest module under `src/`. Read `docs/` first -
`architecture.md` covers the move/clock authority model
(`GamesService.applyMove`), the event-emitter decoupling between services
and `RealtimeGateway` and the time-control classification scheme;
`protocol.md` the full Socket.IO protocol table; `features.md` daily games,
reviews, the explorer and the social features; `performance.md` the move
path and clustering.
The notes below are things a future change is likely to trip over that
aren't obvious from reading one file in isolation.

- **`src/chess/`** is framework- and Nest-free on purpose (no `@Injectable`,
  no DI) - `ServerChessEngine` and `time-control.ts` are plain, directly
  Vitest-testable modules, mirroring how `../cchess`'s own `ChessEngine.ts`
  is kept domain-pure. Don't let Nest/TypeORM concepts leak in here.
- **`GamesService` is the single source of truth for game state.** Every
  move, whether it came in over REST (`POST /games/:id/moves`) or the
  gateway (`game:move`), goes through `GamesService.applyMove` - never
  mutate a `Game`/`Move` row anywhere else.
- **Relation properties on entities must be typed `Relation<T>`** (from
  `typeorm`), not the bare class, e.g. `white!: Relation<User>;`. This repo
  is ESM, and TypeScript's `emitDecoratorMetadata` otherwise emits the raw
  class reference as `design:type`, which throws `ReferenceError: Cannot
access 'X' before initialization` at runtime for any circular entity
  pair (`Game` <-> `Move` is the one that actually cycles today, but every
  entity relation here uses `Relation<T>` defensively). If you add a new
  `@ManyToOne`/`@OneToOne` and skip this, it may work in this module but
  break the moment something imports it circularly - just always do it.
- **All relative imports need an explicit `.js` extension** (e.g. `from
'./games.service.js'` even though the file is `games.service.ts`) - this
  is a `"module": "nodenext"` ESM project, not the usual Nest CommonJS
  setup. `tsc` will fail loudly if you forget.
- **TypeORM `relations` options take the object form**, not a string array
  - `relations: { white: true, black: true }`, not `['white', 'black']`.
    This version of TypeORM (1.x) dropped the array shorthand.
- **Per-game mutex**: `GamesService` serializes `applyMove`/`resign`/
  `offerDraw`/`respondDraw`/`abort`/flag-fall-timeout per game id through
  `KeyedMutex` (`src/common/keyed-mutex.ts`). Any new game-mutating method
  needs to go through `this.mutex.runExclusive(gameId, ...)` too, or it can
  race the clock's `setTimeout` - and so that shutting down waits for it:
  `main.ts` enables Nest's shutdown hooks, and
  `GamesService.beforeApplicationShutdown` drains the mutex before TypeORM
  closes the database, so a move already broadcast (moves are broadcast
  before they're saved) is still saved on a deploy's SIGTERM - or on a
  test's `app.close()`.
  `RealtimeGateway` does the same for its pushes that read the database
  with nothing awaiting them (friend status, a friend request, `dm:typing`):
  each runs through its `InFlight` (`src/common/in-flight.ts`), drained in
  its own `beforeApplicationShutdown`. A new listener like that goes
  through `this.inFlight.run(...)` too.
- **Services never depend on `RealtimeGateway` directly** - they emit
  events via `EventEmitter2` (`game.created`, `game.move`, `game.ended`,
  `challenge.*`, `friend.*`) and only `RealtimeGateway` listens
  (`@OnEvent`) and pushes to Socket.IO rooms. Keep it this way; it's what
  lets e.g. a matchmaking pairing notify the _other_ player, who isn't the
  one making the current request.
- **One `@OnEvent` per event name.** EventEmitter2 reads an array as the
  parts of a single dotted name, so `@OnEvent([a, b])` listens for `a.b`
  and never fires - that silently broke the challenge decline/cancel pushes
  until it was caught. Stack one decorator per event on the handler instead.
- **Telemetry is OpenTelemetry, off unless `OTEL_EXPORTER_OTLP_ENDPOINT`
  is set** (docs/observability.md). `src/telemetry/instrument.ts` starts
  the SDK before the app (`node --import`, so its instrumentations are in
  place before express, pg and socket.io are imported); the app's own
  metrics are in `src/telemetry/metrics.ts`, taken from the API's global
  meter as that module is imported - a no-op when the SDK isn't running.
  A per-worker gauge reads only what that worker holds, so the workers'
  values add up; anything a forwarded cluster request runs again on the
  owner (as `applyMove` does) must be measured on one side only.
- **"Is this user online?" goes through `PresenceService`**
  (`src/presence/`, a global module the gateway hands its server to on
  init), not the gateway itself - so friends and profiles can ask without a
  dependency on `RealtimeGateway`. It reads the `user:{id}` rooms through
  the Socket.IO adapter, so it sees every cluster worker.
- **Email goes through `Mailer`** (`src/mail/`, a global module): Resend's
  HTTP API when `RESEND_API_KEY` is set, otherwise `LogMailer`, which only
  logs - and keeps what it would have sent in `sent`, for a test to read.
  Both vitest configs blank the key, so no test ever sends.
- **Account email is single-use links** (`AccountEmailService`): verify,
  change of address and password reset, each token stored hashed in
  `email_tokens`, a new one replacing the unused one of its kind, and
  redeemed with a conditional `UPDATE` so two clicks can't both use it. A
  reset revokes every refresh token. See docs/features.md, "Accounts and
  safety".
- **Rate limits** (`src/auth/rate-limits.ts`, `SlidingWindowLimiter`) are in
  memory, per cluster worker, and off with `AUTH_RATE_LIMITS=false` - the
  e2e config sets it, since every request there comes from one address.
  Anything else that drives a local server hard from one address (the
  app's e2e backend, the bots) needs it too.
- **Blocks are global** (`BlocksModule`): friends, challenges, rematches,
  game chat, matchmaking and daily seeks each ask `BlocksService`, which
  imports none of them. What a block ends elsewhere, it ends by emitting
  `user.blocked`, awaited (`emitAsync`) so it's done by the reply. A seek
  carries `avoidUserIds`, which `canPair` checks.
- **The legal pages are drafts** (`src/web/pages/legal-pages.ts`), to be
  reviewed before the app is published. Their dates are `TERMS_VERSION`
  and `PRIVACY_VERSION` (`src/legal/legal.ts`): changing the terms' date
  asks every player to accept them again.
- **`GET /users/:username` lives in `ProfilesModule`**, not `UsersModule` -
  it needs games, friends and presence, which `UsersModule` can't import
  without a cycle. `app.module.ts` registers it after `UsersModule` so
  `GET /users/me` is matched first.
- **Rating history isn't stored on its own** - it's read back from rated
  games, each keeping both players' `*RatingAtStart` and `*RatingDiff`
  (see `src/profiles/rating-stats.ts`). Keep recording both on every rated
  game, or the history and the activity feed lose that game.
- **`RematchService` works on finished games straight from the
  database** (`src/games/rematch.service.ts`), not through `GamesService`'s
  in-memory caches, which only hold games in progress - and it guards the
  start with a conditional `UPDATE` so two racing acceptances can't both
  start a rematch. The new game goes through `createGame` like any other,
  carrying its series (`GameSeries`) over the cluster wire. A game created
  without one works out whether it carries a series on anyway, from both
  players' last finished games (`seriesContinuedBy`) - so every route to a
  game, seeks and challenges included, counts back-to-back games between
  the same two as a rematch.
- **Guests are real `User` rows** (`isGuest: true`, `POST /auth/guest`),
  not a separate concept - they just never get `Rating` rows, and
  `GamesService.createGame` automatically marks a game `rated: false` if
  either side is a guest. Don't special-case guests outside of those two
  places - a guest simply has no `Rating` row, which is how e.g. a game
  records a null rating for them.
- **Ratings are Glicko-2** (`src/games/glicko2.ts`, Glickman's paper
  linked at its top): each `Rating` row holds a `rating`, a `deviation`
  (RD, how uncertain it is) and a `volatility`, plus `lastRatedAt`. The
  paper rates games in batches ("rating periods"); here each rated game is
  rated on its own as it ends (`rateGame`), with the player's RD first
  grown for the rating periods (`RATING_PERIOD_DAYS`) since their last
  rated game, then kept between `MIN_DEVIATION` and the starting 350.
  `updateRating` is the paper's steps 2-8 unchanged, and is tested against
  its worked example. A rating is provisional while its RD is above 110
  (`isProvisional`, next to the `Rating` entity).
- **Games record their players' ratings.** `createGame` stores each
  player's rounded rating and RD at the start
  (`white`/`blackRatingAtStart`, `white`/`blackDeviationAtStart`, also for
  casual games), and `finalize` rates a rated, completed game from the
  players' current `Rating` rows, storing the change in their rounded
  ratings (`whiteRatingDiff`/`blackRatingDiff`) on the game row before
  applying the new ratings. They reach clients as `rating`/`provisional`
  on each player in `GameStateDto` (so `game:state`/`game:created`/
  `game:over`), the two diffs on it, `rating`/`provisional` on profile
  ratings, and `opponentRating`/`opponentProvisional`/`ratingDiff` in
  `GET /games`.
- **Matchmaking's seek queue and `GamesService`'s per-game clock
  timers/engine cache are all in-process memory**, not persisted - don't
  assume they survive a restart. Under `CLUSTER_WORKERS > 1` they're made
  _routable_ across worker processes (see below) rather than moved out of
  memory entirely; a bare restart still loses them the same as today.
- **Daily games keep nothing that matters in memory** (`docs/features.md`'s
  "Daily games"). Their moves are days apart, so a restart in between is the
  usual case, not a corner one: no flag timer (`DailyDeadlineSweeper`
  finds games out of time in the database every minute, each worker ending
  those it owns), no disconnect forfeit, no pre-moves, and their seeks
  (`src/daily-seeks/`) and conditional moves (`conditional_moves`, played
  in `applyMove` after the opponent's move) are rows. A daily time control
  is just whole days in `initialSeconds` (`isDailyTimeControl`), so a
  deadline is `(lastMoveAt ?? createdAt) + remaining` (`daily.ts`'s
  `moveDeadline`), never stored. Anything new that waits on a player
  should check `isDailyGame` and, if it'd wait days, live in the database.
  `assertNotPlaying` is about live games only: daily games are played
  alongside anything, up to `MAX_ACTIVE_DAILY_GAMES` (`assertCanStart`
  picks the check for a time control).
- **Maintenance (`src/maintenance/`)** stops new live games from the
  moment it's announced - its `startsAt`, a few minutes on, is only the
  earliest the restart may come, for the app's banner - so a deploy or reboot (cchess-infra's
  `scripts/maintenance.sh`) waits for the games in progress rather than
  cutting them off. Daily games aren't stopped: a restart loses none of
  them. It's kept in memory - the restart it's for ends it - and under
  clustering set on every worker by the one the request reached, since any
  worker may create a game. Every way into a live game checks it:
  `assertCanStart` (challenges, rematches), `MatchmakingService.seek`, and
  `createGameLocal` itself, for seeks paired as it began. A new way to
  start a live game should go through `assertCanStart` too. The
  `/internal/maintenance` routes answer only connections from the api's own
  machine (`LoopbackOnlyGuard`, by the socket's address, never a forwarded
  header) and Caddy refuses `/internal/*` as well.
- **Multi-process sharding (`src/cluster/`, opt-in via `CLUSTER_WORKERS`)**
  parallelizes the one thing that actually needed it - `GamesService`'s
  per-move work - without touching its logic. `main.ts` forks one Node
  worker per shard; each `gameId` is deterministically owned by exactly one
  worker (`cluster.util.ts`'s `ownerIndex`, a plain hash mod worker count -
  no coordination needed). `GamesService`'s mutating methods
  (`createGame`/`applyMove`/`resign`/`abort`/`offerDraw`/`respondDraw`/
  `forfeitByAbandonment`) check `isMine(gameId)` and forward to the owning
  worker over `ClusterBus` (`cluster-bus.ts`, request/response RPC over
  Node's own `cluster` IPC, relayed by the primary - see
  `cluster-primary.ts`) when they don't own it; the owning worker's copy of
  the SAME method then runs the real mutex/engine-cache/DB logic exactly as
  it does single-process. `MatchmakingService` takes a simpler path: its
  seek queue is pinned entirely to worker 0 (matching is cheap/infrequent,
  not worth distributing) rather than ownership-routed per seek.
  Socket.IO's own cross-worker room broadcast rides on
  `@socket.io/redis-adapter` (`cluster-io-adapter.ts`) - **not** plain
  `cluster` IPC, which load testing found silently drops some broadcasts
  under concurrent load (~100 simultaneous games); Redis doesn't have that
  failure mode at this scale. `RealtimeGateway` needed no changes for any
  of this: its `@OnEvent` listeners already only fire on whichever worker
  actually ran the mutation, and the adapter is what fans that one
  broadcast out to every worker's matching sockets.
  **A related gotcha if you ever add a new broadcast target**: game events
  go to the players' `user:{id}` rooms (permanent, joined at
  `handleConnection`), not a per-game room joined on `game:join` - this
  means a socket can be listening for a game's moves _before_ its own
  client has processed `game:created`/`game:join` for that game, so a
  client-side move counter must track the server's own ply number
  idempotently (ignore a `ply` at or below what you've already applied),
  not blindly `+= 1` per event received - a 'game:state' snapshot and a
  live `game:move` push can describe the same ply through two independent
  channels that arrive in either order. `scripts/load-test/load-test.mjs` had exactly
  this bug (harness-side only - the server's own game state was never
  wrong in any of this investigation); fixed there, and worth keeping in
  mind for the real client too.
  **Worker count isn't "more is better"** - load testing on a 10-core
  machine across several concurrency levels (100/500/1000 simultaneous
  bullet games) consistently found `CLUSTER_WORKERS=4` as the latency
  sweet spot: throughput improves from 1 to ~4 workers, then p95/p99
  latency gets _worse_ past 4, not just flatter, as cross-worker
  coordination overhead (the `ClusterBus` IPC relay through the primary,
  the Redis publish/subscribe hop) grows faster than the per-worker CPU
  relief is worth. The same total-worker-count ceiling holds whether it's
  one process or split across several (e.g. two 2-worker processes
  performs like one 4-worker process; two 4-worker processes performs like
  one 8-worker process, which is already past the sweet spot) - re-measure
  per deployment rather than assuming either "more workers" or "more
  processes" is free.
- **`GamesService` keeps live `Game`/`Move` state in memory per game it
  owns** (`gameCache`/`movesCache`, alongside the existing `engines`
  cache) - `getGameOrThrow`/`getGameWithMoves` read from these first,
  falling back to the DB only on a cold cache (e.g. just after a worker
  restart). `applyMove` also broadcasts the `game.move` event _before_
  awaiting its own DB write, not after - `EventEmitter2`'s dispatch into
  `RealtimeGateway`'s listener is synchronous, so the socket.io frame is
  already queued on the OS socket before the DB transaction's `await` even
  starts, cutting the DB round trip out of player-perceived move latency.
  Two correctness consequences this creates, both already handled, worth
  knowing before changing any of it:
  1. Broadcasting before the write lands means a REST read racing the
     broadcast (a client reacts to `game:move` and immediately does
     `GET /games/:id`) could otherwise beat the DB write and see a stale
     move count - this is exactly what `movesCache` exists to prevent:
     `getGameWithMoves` serves from it instead of the `moves` table for
     any game this worker still has cached.
  2. `getGameWithMoves` is ownership-routed (`isMine`/`ownerIndex`
     forwarding over `ClusterBus`, mirroring every mutating method) even
     though it's a read - necessary because Node's `cluster` module
     round-robins HTTP requests across workers regardless of which one
     owns a given `gameId`, and only the owning worker's cache is
     guaranteed consistent with its own in-flight write. `getGameOrThrow`
     doesn't need this: it's only ever called from within an
     already-ownership-routed mutating method, never directly from a
     controller.
- **`applyMove`'s DB writes use raw parameterized SQL (`manager.query()`),
  not `manager.save()`/`QueryBuilder`** - profiling a loaded cluster found
  TypeORM's query builder re-templating the full SQL text with regex on
  every call (`replacePropertyNamesForTheWholeQuery` et al.) was the single
  largest CPU cost on this path, bigger than chess.js's own move
  validation. The Move insert and Game update are both fixed-shape
  statements, so a query builder isn't buying anything per call - static
  SQL text with `$1`/`$2` placeholders skips that templating entirely for
  the same transaction/semantics. Worth checking for the same pattern
  (`manager.save`/`createQueryBuilder` on a hot, high-frequency path)
  before assuming any other slow endpoint needs a different fix.
- **`ServerChessEngine.attemptMove` resolves the full game-over reason
  itself** (checkmate/stalemate/insufficient-material/etc.), rather than
  callers making a separate `getGameOverReason()` call afterward -
  chess.js's `isCheckmate()`/`isStalemate()` each independently regenerate
  the full legal-move list (its most expensive operation), so calling
  either a second time after `attemptMove` already needed that same
  information doubles the cost for nothing. `getGameOverReason()` still
  exists as a public method (used to inspect an already-built engine
  outside of a move, and by its own tests) - just don't call it right
  after `attemptMove` on the hot path.
- **`DB_POOL_SIZE` env var overrides the cluster-aware pool size formula
  outright** (see `app.module.ts`) - useful when Postgres is on a separate
  host from the app with its own `max_connections` headroom to spend; the
  formula's own conservative default assumes they're colocated.
- **`getGameOrThrow` never loads the `white`/`black` relations** - it's used
  on the hot move/resign/draw/abort path, and nothing there needs the joined
  `User` rows (`colorOf` only compares `whiteId`/`blackId` columns). Only
  `getGameWithMoves` (display/PGN callers) does a relation-loaded fetch.
  `finalize()` attaches `game.white`/`game.black` itself (two PK lookups,
  once per finished game) because the `game.ended` event it emits always
  needs them for the broadcast DTO. If you add a new method that reads
  `game.white`/`game.black` from a game object that came from
  `getGameOrThrow`, it'll be `undefined` at runtime despite the TS type
  saying otherwise - either fetch relations explicitly or use
  `getGameWithMoves`.

## Testing

Two runs, with a hard line between them:

- **`npm test` - unit specs, `src/**/*.spec.ts`, colocated with the code.**
  No database, network, Redis or `.env`: they run anywhere, in about a
  second. `vitest.config.ts` points `DB_*`, `REDIS_*` and the lichess URL
  at a port nothing listens on (`127.0.0.1:9`) - `cluster.util.ts` loads
  `.env` on import, and dotenv never overwrites a var already set, so the
  dev database can't leak in, and anything that tries to connect is
  refused at once rather than touching a real one. Two kinds:
  - Pure rules, in modules of their own beside the service that applies
    them - `clock.ts` (`clockForMove`), `premoves.ts`, `game-rules.ts`,
    `rating-changes.ts`, `conditional-moves.ts`, `glicko2.ts`,
    `seek-matching.ts`... A service decides nothing it could ask one of
    these; a new rule goes in one, tested there.
  - A service over stand-ins for its repositories and the services it
    calls - plain `vi.fn()` objects passed to its constructor, no Nest
    container (`daily-seeks.service.spec.ts`, `explorer.service.spec.ts`,
    `explorer.sweeper.spec.ts`). For what it does with the answers, not
    the SQL behind them.
- **`npm run test:e2e` - `test/**/*.e2e-spec.ts`, against Postgres.**
  - `test/*.e2e-spec.ts` - full HTTP (and, for `realtime.e2e-spec.ts`,
    Socket.IO) flows through the real `AppModule` via `test/utils/app.ts`'s
    `createTestApp()`/`createListeningTestApp()`: controllers, guards and
    DTO validation together.
  - `test/integration/*.e2e-spec.ts` - a service on the database through a
    local `Test.createTestingModule` registering just the entities it needs
    (`games.service`, `daily-seeks.service`): what needs real persistence -
    raw SQL, transactions, a claim two requests race for, timers firing.

  Keep each case where it belongs: a rule's permutations in its unit spec,
  and one e2e case for the path through the stack that uses it.

The e2e run shares one Postgres database (`cchess_be_test`), which brings
two things worth knowing before you add a test there:

- **No more free per-test isolation.** SQLite `:memory:` gave every test a
  throwaway database for free; a shared Postgres database doesn't. Every
  test app boot (`test/utils/app.ts`'s `createTestApp()`, and
  the integration specs' own `buildModule()`) truncates every table first
  via `test/utils/db.ts`'s `truncateAllTables` (table names come from entity
  metadata, not a hardcoded list). If you build a new test harness that
  spins up its own `TestingModule`/`DataSource` instead of reusing one of
  these, it needs the same truncate call, or state will leak between tests
  and across repeated full-suite runs.
- **Fake timers don't mix with real async I/O.** `vi.advanceTimersByTimeAsync`
  drains the microtask queue and fires due fake timers in a loop, but a real
  Postgres query's promise resolves via libuv's I/O poll phase (an actual
  network round-trip), not just microtasks - it does not reliably resolve
  inside that loop. This bit the flag-fall test (`games.service.e2e-spec.ts`)
  when the DB was still synchronous SQLite (where every query resolved on
  the very next microtask tick, masking the issue entirely). The fix there:
  don't fake time at all - construct the game with the shortest clock there
  is (`{ initialSeconds: 1, incrementSeconds: 0 }`) so the real `setTimeout`
  fires a second later, then poll with a short real delay instead of asserting
  immediately. If you need to test something timer-driven again, reach for
  that pattern (or a tiny real wait) before fake timers - or, better, pull
  the timing rule out into a pure function and unit-test it with plain
  numbers, as `clockForMove` is.
