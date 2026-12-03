import { metrics } from '@opentelemetry/api';
import type { DataPoint } from '@opentelemetry/sdk-metrics';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Game } from '../games/entities/game.entity.js';
import type { GameMetricsService as GameMetricsServiceType } from './game-metrics.service.js';

/** Collects on demand, as the SDK's periodic reader would on its timer. */
class TestReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

const reader = new TestReader();
const provider = new MeterProvider({ readers: [reader] });

/** Every data point of a metric, as attributes and value. */
async function points(name: string) {
  const { resourceMetrics } = await reader.collect();
  const metric = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((m) => m.descriptor.name === name);
  return (metric?.dataPoints ?? []).map((p: DataPoint<unknown>) => ({
    attributes: p.attributes,
    value: p.value,
  }));
}

function game(fields: Partial<Game>): Game {
  return {
    gameType: 'blitz',
    rated: true,
    status: 'active',
    resultReason: null,
    ...fields,
  } as Game;
}

describe('GameMetricsService', () => {
  let service: GameMetricsServiceType;

  beforeAll(async () => {
    // metrics.ts takes its meter as it's imported - so the provider has to
    // be in place first, as instrument.ts makes sure it is in the app.
    metrics.setGlobalMeterProvider(provider);
    const { GameMetricsService } = await import('./game-metrics.service.js');
    service = new GameMetricsService(
      {
        liveGamesInMemory: () =>
          new Map([
            ['bullet', 2],
            ['blitz', 1],
          ]),
      } as never,
      { waitingSeekCount: () => 3 } as never,
      { localSocketCount: () => 7 } as never,
    );
  });

  afterAll(async () => {
    service.onModuleDestroy();
    await provider.shutdown();
    metrics.disable();
  });

  it('counts games started, by game type and rated', async () => {
    service.onGameCreated({ game: game({ gameType: 'bullet', rated: false }) });

    expect(await points('cchess.games.started')).toEqual([
      {
        attributes: { 'cchess.game_type': 'bullet', 'cchess.rated': false },
        value: 1,
      },
    ]);
  });

  it('counts moves, by game type', async () => {
    service.onGameMove({ game: game({ gameType: 'rapid' }) });
    service.onGameMove({ game: game({ gameType: 'rapid' }) });

    expect(await points('cchess.moves')).toEqual([
      { attributes: { 'cchess.game_type': 'rapid' }, value: 2 },
    ]);
  });

  it('counts games ended, with how they ended', async () => {
    service.onGameEnded({
      game: game({ status: 'completed', resultReason: 'checkmate' }),
    });
    service.onGameEnded({ game: game({ status: 'aborted' }) });

    expect(await points('cchess.games.ended')).toEqual([
      {
        attributes: {
          'cchess.game_type': 'blitz',
          'cchess.rated': true,
          'cchess.status': 'completed',
          'cchess.result_reason': 'checkmate',
        },
        value: 1,
      },
      {
        attributes: {
          'cchess.game_type': 'blitz',
          'cchess.rated': true,
          'cchess.status': 'aborted',
          'cchess.result_reason': 'none',
        },
        value: 1,
      },
    ]);
  });

  it('reads the live games, sockets and seeks when collected', async () => {
    expect(await points('cchess.games.live')).toEqual([
      { attributes: { 'cchess.game_type': 'bullet' }, value: 2 },
      { attributes: { 'cchess.game_type': 'blitz' }, value: 1 },
    ]);
    expect(await points('cchess.sockets.connected')).toEqual([
      { attributes: {}, value: 7 },
    ]);
    expect(await points('cchess.seeks.waiting')).toEqual([
      { attributes: {}, value: 3 },
    ]);
  });
});
