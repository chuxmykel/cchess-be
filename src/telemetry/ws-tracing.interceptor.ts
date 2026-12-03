import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { Observable } from 'rxjs';
import type { Socket } from 'socket.io';

const tracer = trace.getTracer('cchess-be');

/**
 * A span for each Socket.IO event a gateway handles - `ws game:move` - so
 * a move is a trace: its Postgres queries and the pushes it sends inside
 * it. OpenTelemetry's Socket.IO instrumentation can't make these: Nest
 * listens on the socket another way than the `socket.on` it patches, so it
 * sees only `connection`. With telemetry off, the tracer is a no-op.
 */
@Injectable()
export class WsTracingInterceptor implements NestInterceptor {
  intercept(
    executionContext: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    if (executionContext.getType() !== 'ws') return next.handle();
    const ws = executionContext.switchToWs();
    const event = ws.getPattern();
    const userId = (
      ws.getClient<Socket>().data as { user?: { userId?: string } } | undefined
    )?.user?.userId;

    const span = tracer.startSpan(`ws ${event}`, {
      kind: SpanKind.SERVER,
      attributes: {
        'messaging.system': 'socket.io',
        'messaging.operation.type': 'process',
        'messaging.destination.name': event,
        ...(userId ? { 'enduser.id': userId } : {}),
      },
    });
    const spanContext = trace.setSpan(context.active(), span);

    // The handler runs when Nest subscribes, after this returns: subscribe
    // inside the span's context, so everything it starts is a child. The
    // span ends in the teardown, which runs once however the subscription
    // ends - completed, failed, or unsubscribed after the first value.
    return new Observable((subscriber) => {
      const subscription = context.with(spanContext, () =>
        next.handle().subscribe({
          next: (value) => subscriber.next(value),
          error: (error: unknown) => {
            span.recordException(error as Error);
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: (error as Error).message,
            });
            subscriber.error(error);
          },
          complete: () => subscriber.complete(),
        }),
      );
      return () => {
        subscription.unsubscribe();
        span.end();
      };
    });
  }
}
