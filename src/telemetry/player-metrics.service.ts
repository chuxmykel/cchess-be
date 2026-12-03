import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { ObservableResult } from '@opentelemetry/api';
import { Repository } from 'typeorm';

import { WORKER_INDEX } from '../cluster/cluster.util.js';
import { User } from '../users/entities/user.entity.js';
import { meter } from './metrics.js';

/** The windows a player counts as active in: seen within the last day,
 * week, or month. */
const PERIODS = { '1d': 1, '7d': 7, '30d': 30 } as const;
type Period = keyof typeof PERIODS;

/** How long one count of the database stands before it's asked again -
 * the SDK collects every 15s, far more often than these change. */
export const ACTIVE_PLAYERS_TTL_MS = 60_000;

interface ActiveCounts {
  period: Period;
  guest: boolean;
  players: number;
}

/**
 * Players active lately - seen within a day, a week, a month (their
 * last sign-in or socket connection), accounts and guests apart, bots
 * left out. Read off the database, so only one worker reports it: every
 * worker would report the same count, and the server's would be that
 * many times too big.
 */
@Injectable()
export class PlayerMetricsService implements OnModuleDestroy {
  private readonly activePlayers = meter.createObservableGauge(
    'cchess.players.active',
    {
      description:
        'Players seen within the period (1d, 7d, 30d), accounts and guests apart.',
    },
  );
  private cached: { at: number; counts: ActiveCounts[] } | null = null;
  private readonly observe = async (result: ObservableResult) => {
    for (const { period, guest, players } of await this.counts()) {
      result.observe(players, {
        'cchess.period': period,
        'cchess.guest': guest,
      });
    }
  };

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {
    if (WORKER_INDEX === 0) this.activePlayers.addCallback(this.observe);
  }

  onModuleDestroy(): void {
    this.activePlayers.removeCallback(this.observe);
  }

  private async counts(): Promise<ActiveCounts[]> {
    if (this.cached && Date.now() - this.cached.at < ACTIVE_PLAYERS_TTL_MS) {
      return this.cached.counts;
    }
    const row = await this.users
      .createQueryBuilder('u')
      .select(
        Object.entries(PERIODS).flatMap(([period, days]) =>
          [true, false].map(
            (guest) =>
              `COUNT(*) FILTER (WHERE u."lastSeenAt" > now() - interval '${days} days' AND u."isGuest" = ${guest}) AS "${period}:${guest}"`,
          ),
        ),
      )
      .where('u."isBot" = false')
      .andWhere('u."accountDeletedAt" IS NULL')
      .getRawOne<Record<string, string>>();
    const counts = Object.keys(PERIODS).flatMap((period) =>
      [true, false].map((guest) => ({
        period: period as Period,
        guest,
        players: Number(row?.[`${period}:${guest}`] ?? 0),
      })),
    );
    this.cached = { at: Date.now(), counts };
    return counts;
  }
}
