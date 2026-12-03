# Observability

The server reports traces and metrics with
[OpenTelemetry](https://opentelemetry.io), over OTLP, to whatever collector
`OTEL_EXPORTER_OTLP_ENDPOINT` names. In production that's
[cchess-infra](https://github.com/chuxmykel/cchess-infra)'s Alloy, which
passes them on to Prometheus (metrics) and Tempo (traces), with Grafana to
look at them. Logs aren't sent this way: they stay on stdout, where Docker
keeps them and Alloy reads them for Loki - as JSON with `LOG_FORMAT=json`,
so Loki can read each line's level and context.

## Turning it on

It's off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Then
`src/telemetry/instrument.ts` starts the SDK before the app, given to Node
as `--import` (the Dockerfile's command, and `npm run start:prod`):

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
  node --import ./dist/telemetry/instrument.js dist/main.js
```

With it unset, `instrument.ts` imports nothing of OpenTelemetry, and the
metric calls in the app go to the API's no-op meter, so dev, the tests and a
server without a collector pay nothing. `npm run start:dev` never loads it.

To look at it on your own machine, Grafana's all-in-one image runs a
collector, Prometheus, Tempo, Loki and Grafana in one container:

```sh
docker run --rm -p 3300:3000 -p 4318:4318 grafana/otel-lgtm
```

Then start a build as above and open Grafana at http://localhost:3300
(admin/admin). Port 3300 keeps it clear of this server's own 3000.

The rest is OpenTelemetry's own environment variables:
`OTEL_SERVICE_NAME` (default `cchess-be`), `OTEL_METRIC_EXPORT_INTERVAL` (ms,
default 15000 here, against the SDK's 60000), `OTEL_RESOURCE_ATTRIBUTES`,
`OTEL_SDK_DISABLED=true` to keep it off with an endpoint set. The protocol
is always `http/protobuf` (`OTEL_EXPORTER_OTLP_PROTOCOL` is ignored), and
the sampler is `instrument.ts`'s own (`OTEL_TRACES_SAMPLER` is ignored).

## What's reported

**Traces**, from the instrumentations in `instrument.ts`: each HTTP request
(not `/health`, which the healthcheck asks every 10s), Nest's handler and
middleware, each Postgres query inside a request (the statement, its
parameters not included), and each Socket.IO event received (not the
clients' `ping`) and emitted. Every trace is kept but one that would start
with an emit: the pushes a clock, a sweeper or another player's move sends
would each be a trace of one span, burying the rest. An emit inside a
request or a received event stays, in that one's trace.

**Metrics** the instrumentations make, among others:

| Metric                                                     | What it is                                               |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| `http.server.request.duration`                             | REST latency, by route, method and status                |
| `db.client.operation.duration`                             | Query latency                                            |
| `db.client.connection.count`                               | The Postgres pool, by state (idle, used)                 |
| `nodejs.eventloop.delay.*`, `nodejs.eventloop.utilization` | How busy the event loop is: every game's moves run on it |
| `v8js.memory.heap.used`, `v8js.gc.duration`                | The heap and garbage collection                          |

**The app's own** (`src/telemetry/`), every one with `cchess.game_type`
(`bullet`, `blitz`, `rapid`, `classical`, `daily`) where it fits:

| Metric                     | Type          | What it is                                                                                                                                                      |
| -------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cchess.games.started`     | counter       | Games created, also by `cchess.rated`                                                                                                                           |
| `cchess.games.ended`       | counter       | Games over, also by `cchess.rated`, `cchess.status` (`completed`, `aborted`) and `cchess.result_reason` (`checkmate`, `timeout`, ...)                           |
| `cchess.moves`             | counter       | Moves played                                                                                                                                                    |
| `cchess.move.duration`     | histogram (s) | How long the server takes over a move, from its being asked for to its being applied, waiting for the game's lock included                                      |
| `cchess.games.live`        | gauge         | Live games in progress, not daily ones                                                                                                                          |
| `cchess.sockets.connected` | gauge         | Signed-in sockets                                                                                                                                               |
| `cchess.seeks.waiting`     | gauge         | Seeks waiting for an opponent                                                                                                                                   |
| `cchess.accounts.created`  | counter       | Accounts signed up                                                                                                                                              |
| `cchess.guests.created`    | counter       | Guests started                                                                                                                                                  |
| `cchess.players.active`    | gauge         | Players seen (signed in or connected) within `cchess.period` (`1d`, `7d`, `30d`), by `cchess.guest`; bots left out. Read off the database at most once a minute |

Prometheus renames them its own way: dots become underscores, a counter
gains `_total`, and a unit is added - `cchess_moves_total`,
`cchess_move_duration_seconds_bucket`.

**With `CLUSTER_WORKERS`**, each worker reports on its own, as the instance
`worker-<n>` (`service.instance.id`), and the primary reports nothing. Every
metric above is the worker's own share, so a sum across instances is the
server's: the gauges read only what the worker holds (its games, its
sockets, and the seek queue on the matchmaker), and a move forwarded to the
worker owning its game is timed once, on the worker it was asked of. `cchess.players.active` is the exception, read off the database:
worker 0 alone reports it.

Every counter starts at 0 for each combination of its attributes when the
api starts (`GameMetricsService.onModuleInit`): a series that first
appears at 1 has no 0 before it, and Prometheus's `rate()` and `increase()`
would never count its first game.

The api also logs `Nest application successfully started` on every start
and `Maintenance announced, ...` / `Maintenance ended` - cchess-infra's
dashboards mark them on their graphs.

## Adding a metric

An instrument goes in `src/telemetry/metrics.ts`, named in OpenTelemetry's
style (`cchess.<thing>`, dotted, the unit given apart). Count something a
domain event already says by listening for it in `GameMetricsService`, as
the game counters do; time or count something inside a service by importing
the instrument there, as `GamesService.applyMove` does. Keep attributes to a
few values each (a game type, not a game id): every combination of them is
a series of its own, kept by Prometheus.
