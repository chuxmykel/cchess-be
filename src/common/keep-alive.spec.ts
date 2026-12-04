import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { KEEP_ALIVE_TIMEOUT_MS, outlastProxyKeepAlive } from './keep-alive.js';

/** Past Node's own keep-alive timeout (5 s, and the second or so it waits
 * on top), as a proxy's idle connection can be. */
const IDLE_MS = 8_000;

const servers: Server[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

async function listen(fix: boolean): Promise<number> {
  const server = createServer((_req, res) => res.end('ok'));
  if (fix) outlastProxyKeepAlive(server);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** A connection held open between requests, as a proxy holds one. */
async function open(port: number) {
  const socket = connect(port, '127.0.0.1');
  sockets.push(socket);
  let closed = false;
  socket.on('close', () => (closed = true));
  socket.on('error', () => (closed = true));
  await new Promise((resolve) => socket.once('connect', resolve));
  return {
    isClosed: () => closed,
    get: () =>
      new Promise<string>((resolve, reject) => {
        socket.once('data', (data) => resolve(data.toString()));
        socket.once('close', () => reject(new Error('connection closed')));
        socket.write('GET / HTTP/1.1\r\nHost: api\r\n\r\n');
      }),
  };
}

describe('outlastProxyKeepAlive', () => {
  it('keeps idle connections longer than Caddy does (2 minutes)', () => {
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(120_000);
  });

  it(
    "serves a request on a connection left idle past Node's default, where an unfixed server has closed it",
    async () => {
      const [fixed, unfixed] = await Promise.all([
        listen(true).then(open),
        listen(false).then(open),
      ]);
      expect(await fixed.get()).toMatch(/^HTTP\/1\.1 200/);
      expect(await unfixed.get()).toMatch(/^HTTP\/1\.1 200/);

      await new Promise((resolve) => setTimeout(resolve, IDLE_MS));

      // The unfixed server closed it: a proxy's next request there is the
      // reset that came back as a 502.
      expect(unfixed.isClosed()).toBe(true);
      expect(fixed.isClosed()).toBe(false);
      expect(await fixed.get()).toMatch(/^HTTP\/1\.1 200/);
    },
    IDLE_MS + 5_000,
  );
});
