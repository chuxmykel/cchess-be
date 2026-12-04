import type { Server } from 'node:http';

/**
 * How long the api keeps an idle connection open for the next request.
 *
 * Caddy, in front of it, keeps an idle connection to the api open for 2
 * minutes (reverse_proxy's default) and sends the next request on it. Node
 * closes one after 5 seconds: a request Caddy sends just as Node closes
 * the connection is reset, and Caddy answers a POST that way with a 502
 * rather than retry it. Kept longer than Caddy's, so Caddy is always the
 * one to close an idle connection.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 125_000;

export function outlastProxyKeepAlive(server: Server): void {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
}
