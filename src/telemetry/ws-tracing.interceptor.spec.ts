import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { firstValueFrom, from, throwError } from 'rxjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { WsTracingInterceptor as WsTracingInterceptorType } from './ws-tracing.interceptor.js';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter })],
});

function wsContext(event: string, userId?: string): ExecutionContext {
  return {
    getType: () => 'ws',
    switchToWs: () => ({
      getPattern: () => event,
      getClient: () => ({ data: userId ? { user: { userId } } : {} }),
    }),
  } as unknown as ExecutionContext;
}

describe('WsTracingInterceptor', () => {
  let interceptor: WsTracingInterceptorType;

  beforeAll(async () => {
    // The interceptor takes its tracer as it's imported - so the provider
    // has to be in place first, as instrument.ts makes sure it is.
    context.setGlobalContextManager(
      new AsyncLocalStorageContextManager().enable(),
    );
    trace.setGlobalTracerProvider(provider);
    const { WsTracingInterceptor } =
      await import('./ws-tracing.interceptor.js');
    interceptor = new WsTracingInterceptor();
  });

  beforeEach(() => exporter.reset());

  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });

  it('wraps a handled event in a span, with what the handler does inside it', async () => {
    const handler: CallHandler = {
      handle: () =>
        from(
          (async () => {
            await Promise.resolve();
            trace.getTracer('test').startSpan('pg.query').end();
            return 'ok';
          })(),
        ),
    };

    const result = await firstValueFrom(
      interceptor.intercept(wsContext('game:move', 'alice'), handler),
    );

    expect(result).toBe('ok');
    const spans = exporter.getFinishedSpans();
    const event = spans.find((s) => s.name === 'ws game:move');
    const query = spans.find((s) => s.name === 'pg.query');
    expect(event?.attributes).toMatchObject({
      'messaging.destination.name': 'game:move',
      'enduser.id': 'alice',
    });
    expect(query?.parentSpanContext?.spanId).toBe(event?.spanContext().spanId);
  });

  it('marks the span failed when the handler throws', async () => {
    const handler: CallHandler = {
      handle: () => throwError(() => new Error('Not your turn')),
    };

    await expect(
      firstValueFrom(interceptor.intercept(wsContext('game:move'), handler)),
    ).rejects.toThrow('Not your turn');

    const [span] = exporter.getFinishedSpans();
    expect(span.name).toBe('ws game:move');
    expect(span.status).toEqual({
      code: SpanStatusCode.ERROR,
      message: 'Not your turn',
    });
  });

  it('leaves anything but a socket event alone', async () => {
    const handler: CallHandler = { handle: () => from(['ok']) };
    const http = { getType: () => 'http' } as unknown as ExecutionContext;

    await firstValueFrom(interceptor.intercept(http, handler));

    expect(exporter.getFinishedSpans()).toEqual([]);
  });
});
