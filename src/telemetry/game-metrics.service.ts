import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { BatchObservableCallback } from '@opentelemetry/api';

import { DOMAIN_EVENTS } from '../common/events.js';
import type { Game } from '../games/entities/game.entity.js';
import type { GameEvent } from '../games/games.service.js';
import { GamesService } from '../games/games.service.js';
import { MatchmakingService } from '../matchmaking/matchmaking.service.js';
import { PresenceService } from '../presence/presence.service.js';
import { gamesEnded, gamesStarted, meter, movesPlayed } from './metrics.js';

/** A game's attributes on every game metric. */
function gameAttributes(game: Pick<Game, 'gameType' | 'rated'>) {
  return { 'cchess.game_type': game.gameType, 'cchess.rated': game.rated };
}

/**
 * The game metrics read off the domain events - games started and ended,
 * moves - and the gauges read off the services when the SDK collects:
 * live games, sockets, seeks. Each worker reports its own, which add up to
 * the server's (telemetry/instrument.ts names each worker an instance).
 * With telemetry off, all of it goes to OpenTelemetry's no-op meter.
 */
@Injectable()
export class GameMetricsService implements OnModuleDestroy {
  private readonly liveGames = meter.createObservableGauge(
    'cchess.games.live',
    { description: 'Live games in progress, by game type - not daily ones.' },
  );
  private readonly sockets = meter.createObservableGauge(
    'cchess.sockets.connected',
    { description: 'Signed-in sockets connected.' },
  );
  private readonly seeks = meter.createObservableGauge('cchess.seeks.waiting', {
    description: 'Seeks waiting for an opponent.',
  });
  private readonly observe: BatchObservableCallback = (result) => {
    for (const [gameType, count] of this.games.liveGamesInMemory()) {
      result.observe(this.liveGames, count, { 'cchess.game_type': gameType });
    }
    result.observe(this.sockets, this.presence.localSocketCount());
    result.observe(this.seeks, this.matchmaking.waitingSeekCount());
  };

  constructor(
    private readonly games: GamesService,
    private readonly matchmaking: MatchmakingService,
    private readonly presence: PresenceService,
  ) {
    meter.addBatchObservableCallback(this.observe, [
      this.liveGames,
      this.sockets,
      this.seeks,
    ]);
  }

  onModuleDestroy(): void {
    meter.removeBatchObservableCallback(this.observe, [
      this.liveGames,
      this.sockets,
      this.seeks,
    ]);
  }

  @OnEvent(DOMAIN_EVENTS.GAME_CREATED)
  onGameCreated({ game }: GameEvent): void {
    gamesStarted.add(1, gameAttributes(game));
  }

  @OnEvent(DOMAIN_EVENTS.GAME_MOVE)
  onGameMove({ game }: GameEvent): void {
    movesPlayed.add(1, { 'cchess.game_type': game.gameType });
  }

  @OnEvent(DOMAIN_EVENTS.GAME_ENDED)
  onGameEnded({ game }: GameEvent): void {
    gamesEnded.add(1, {
      ...gameAttributes(game),
      'cchess.status': game.status,
      'cchess.result_reason': game.resultReason ?? 'none',
    });
  }
}
