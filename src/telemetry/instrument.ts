// OpenTelemetry: traces and metrics, sent over OTLP. Loaded before the app
// with `node --import ./dist/telemetry/instrument.js dist/main.js` (the
// Dockerfile's command), so the instrumentations are in place before
// express, pg or socket.io are first imported - patching them afterwards
// does nothing.
//
// Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set (and OTEL_SDK_DISABLED
// isn't "true"): then nothing below the check is even imported, so dev, the
// tests and a server without a collector pay nothing for it. Everything
// else is OpenTelemetry's own environment variables (OTEL_SERVICE_NAME,
// OTEL_METRIC_EXPORT_INTERVAL, ...) - see docs/observability.md.

import cluster from 'node:cluster';
import { register } from 'node:module';

// main.ts's dotenv hasn't run yet: read .env here too, for a local run. It
// never overrides what the environment already says, as dotenv doesn't.
try {
  process.loadEnvFile();
} catch {
  // No .env - production, where the environment is the container's.
}

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
const disabled = process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true';
// A cluster's primary only forks workers and relays their messages - it
// serves nothing, so it has nothing to report (main.ts, cluster-primary.ts).
const clusterPrimary =
  cluster.isPrimary && Number(process.env.CLUSTER_WORKERS ?? 1) > 1;

if (endpoint && !disabled && !clusterPrimary) await startTelemetry();

async function startTelemetry(): Promise<void> {
  // This app is ESM, so its imports of instrumented packages go through
  // import-in-the-middle's loader hook. The message channel tells the hook
  // which modules have instrumentations, and only those are wrapped -
  // without it every module the app loads would be.
  const { createAddHookMessageChannel } = await import('import-in-the-middle');
  const { registerOptions, waitForAllMessagesAcknowledged } =
    createAddHookMessageChannel();
  register('import-in-the-middle/hook.mjs', import.meta.url, registerOptions);

  const [
    { NodeSDK },
    { PeriodicExportingMetricReader },
    { OTLPTraceExporter },
    { OTLPMetricExporter },
    {
      resourceFromAttributes,
      envDetector,
      hostDetector,
      osDetector,
      processDetector,
    },
    { HttpInstrumentation },
    { ExpressInstrumentation },
    { NestInstrumentation },
    { PgInstrumentation },
    { SocketIoInstrumentation },
    { RuntimeNodeInstrumentation },
    { ParentBasedSampler, SamplingDecision },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/sdk-metrics'),
    import('@opentelemetry/exporter-trace-otlp-proto'),
    import('@opentelemetry/exporter-metrics-otlp-proto'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-express'),
    import('@opentelemetry/instrumentation-nestjs-core'),
    import('@opentelemetry/instrumentation-pg'),
    import('@opentelemetry/instrumentation-socket.io'),
    import('@opentelemetry/instrumentation-runtime-node'),
    import('@opentelemetry/sdk-trace'),
  ]);

  // Logs stay on stdout, where Docker keeps them and a collector reads them
  // (cchess-infra's Alloy): no OTLP log exporter.
  process.env.OTEL_LOGS_EXPORTER ??= 'none';

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME?.trim() || 'cchess-be',
    // Each cluster worker its own instance, so their series don't collide:
    // the same name across restarts, so a restart doesn't start new ones.
    resource: resourceFromAttributes({
      'service.instance.id': `worker-${process.env.CLUSTER_WORKER_INDEX ?? 0}`,
    }),
    // The SDK's defaults, less its service-instance detector: that one's
    // random ID, new each start, would replace the name above.
    resourceDetectors: [envDetector, hostDetector, osDetector, processDetector],
    traceExporter: new OTLPTraceExporter(),
    // Every trace, but one that would start with a Socket.IO emit: those
    // are the pushes a clock, a sweeper or another player's request sends -
    // a trace each, of one span, would bury everything else. An emit inside
    // a request or a received event is kept, as part of its trace.
    sampler: new ParentBasedSampler({
      root: {
        shouldSample: (_context, _traceId, spanName) => ({
          decision: spanName.startsWith('send ')
            ? SamplingDecision.NOT_RECORD
            : SamplingDecision.RECORD_AND_SAMPLED,
        }),
        toString: () => 'NoRootSocketEmits',
      },
    }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter(),
        exportIntervalMillis: Number(
          process.env.OTEL_METRIC_EXPORT_INTERVAL ?? 15_000,
        ),
      }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        // The healthcheck asks every 10s: a span each would drown the rest.
        // And a socket's own requests (its handshake, its upgrade) would
        // stay open as long as it does, every event it receives or sends a
        // part of that one unending trace - each event is a trace of its
        // own instead.
        ignoreIncomingRequestHook: (request) =>
          request.url === '/health' ||
          (request.url?.startsWith('/socket.io/') ?? false),
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      // requireParentSpan: no spans for queries outside a request - the
      // sweepers' every-minute checks.
      new PgInstrumentation({ requireParentSpan: true }),
      // The app's own keep-alive, every few seconds from every client.
      new SocketIoInstrumentation({ onIgnoreEventList: ['ping'] }),
      // Event loop delay and utilisation, heap and GC - the first signs of
      // a box out of CPU or memory.
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();
  await waitForAllMessagesAcknowledged();

  // Export what's left before exiting: Nest's own shutdown hooks run on
  // SIGTERM first (main.ts), and these after them.
  const shutdown = () => {
    sdk.shutdown().catch(() => undefined);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
