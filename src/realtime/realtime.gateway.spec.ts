import type { Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RealtimeGateway } from './realtime.gateway.js';

/** A promise settled by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('RealtimeGateway.handleDisconnect', () => {
  const isOnline = vi.fn<() => Promise<boolean>>();
  const touchLastSeen = vi.fn<() => Promise<void>>();
  const cancelSeek = vi.fn();
  const warn = vi.fn();
  const friendIds = vi.fn(async () => []);
  const socket = {
    data: { user: { userId: 'alice' }, joinedGames: new Map() },
  } as unknown as Socket;
  let gateway: RealtimeGateway;

  beforeEach(() => {
    vi.resetAllMocks();
    isOnline.mockResolvedValue(false);
    touchLastSeen.mockResolvedValue();
    friendIds.mockResolvedValue([]);
    gateway = new RealtimeGateway(
      {} as never,
      { get: () => 60_000 } as never,
      {} as never,
      {} as never,
      {} as never,
      { cancelSeek } as never,
      { touchLastSeen } as never,
      { friendIds } as never,
      { isOnline } as never,
    );
    vi.spyOn(gateway['logger'], 'warn').mockImplementation(warn);
  });

  afterEach(() => vi.restoreAllMocks());

  it('reports a failed write rather than rejecting, which nothing catches', async () => {
    touchLastSeen.mockRejectedValue(new Error('Connection terminated'));

    await expect(gateway.handleDisconnect(socket)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Connection terminated'),
    );
  });

  it('is waited for on shutdown, before the database closes', async () => {
    const write = deferred<void>();
    touchLastSeen.mockReturnValue(write.promise);
    const disconnect = gateway.handleDisconnect(socket);
    await vi.waitFor(() => expect(touchLastSeen).toHaveBeenCalled());

    gateway.onModuleDestroy();
    let drained = false;
    const shutdown = gateway
      .beforeApplicationShutdown()
      .then(() => (drained = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);

    write.resolve();
    await Promise.all([disconnect, shutdown]);
    expect(drained).toBe(true);
  });

  it('stops where shutdown begins under way', async () => {
    const online = deferred<boolean>();
    isOnline.mockReturnValue(online.promise);
    const disconnect = gateway.handleDisconnect(socket);

    gateway.onModuleDestroy();
    online.resolve(false);
    await disconnect;

    expect(cancelSeek).not.toHaveBeenCalled();
    expect(touchLastSeen).not.toHaveBeenCalled();
  });
});
