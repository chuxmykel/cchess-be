import { metrics } from '@opentelemetry/api';
import type { DataPoint } from '@opentelemetry/sdk-metrics';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { PlayerMetricsService as PlayerMetricsServiceType } from './player-metrics.service.js';

/** Collects on demand, as the SDK's periodic reader would on its timer. */
class TestReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

const reader = new TestReader();
const provider = new MeterProvider({ readers: [reader] });

async function activePlayers() {
  const { resourceMetrics } = await reader.collect();
  const metric = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((m) => m.descriptor.name === 'cchess.players.active');
  return (metric?.dataPoints ?? []).map((p: DataPoint<unknown>) => ({
    attributes: p.attributes,
    value: p.value,
  }));
}

describe('PlayerMetricsService', () => {
  let service: PlayerMetricsServiceType;
  const getRawOne = vi.fn(async () => ({
    '1d:true': '4',
    '1d:false': '2',
    '7d:true': '9',
    '7d:false': '5',
    '30d:true': '20',
    '30d:false': '11',
  }));
  const queryBuilder = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    getRawOne,
  };

  beforeAll(async () => {
    // metrics.ts takes its meter as it's imported - so the provider has to
    // be in place first, as instrument.ts makes sure it is in the app.
    metrics.setGlobalMeterProvider(provider);
    const { PlayerMetricsService } =
      await import('./player-metrics.service.js');
    service = new PlayerMetricsService({
      createQueryBuilder: () => queryBuilder,
    } as never);
  });

  afterAll(async () => {
    service.onModuleDestroy();
    await provider.shutdown();
    metrics.disable();
  });

  it('reports the players seen in each period, accounts and guests apart, leaving bots out', async () => {
    expect(await activePlayers()).toEqual(
      expect.arrayContaining([
        {
          attributes: { 'cchess.period': '1d', 'cchess.guest': true },
          value: 4,
        },
        {
          attributes: { 'cchess.period': '7d', 'cchess.guest': false },
          value: 5,
        },
        {
          attributes: { 'cchess.period': '30d', 'cchess.guest': false },
          value: 11,
        },
      ]),
    );
    expect(await activePlayers()).toHaveLength(6);
    expect(queryBuilder.where).toHaveBeenCalledWith('u."isBot" = false');
  });

  it('asks the database at most once a minute', async () => {
    getRawOne.mockClear();
    await activePlayers();
    await activePlayers();
    expect(getRawOne).not.toHaveBeenCalled();
  });
});
