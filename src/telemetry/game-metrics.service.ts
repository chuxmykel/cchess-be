import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { BatchObservableCallback } from '@opentelemetry/api';

import { DOMAIN_EVENTS } from '../common/events.js';
import type {
  Game,
  GameResultReason,
  GameStatus,
} from '../games/entities/game.entity.js';
import type { GameEvent } from '../games/games.service.js';
import { GamesService } from '../games/games.service.js';
import { MatchmakingService } from '../matchmaking/matchmaking.service.js';
import { PresenceService } from '../presence/presence.service.js';
import { GAME_TYPES } from '../users/users.service.js';
import {
  accountsCreated,
  gamesEnded,
  gamesStarted,
  guestsCreated,
  meter,
  movesPlayed,
} from './metrics.js';

/** Each way a game ends, with the status it ends in - every one, so a new
 * reason has to be added here. */
const ENDINGS: Record<NonNullable<GameResultReason>, GameStatus> = {
  checkmate: 'completed',
  resignation: 'completed',
  timeout: 'completed',
  stalemate: 'completed',
  'draw-agreement': 'completed',
  'threefold-repetition': 'completed',
  'insufficient-material': 'completed',
  'fifty-move-rule': 'completed',
  abandonment: 'completed',
  abort: 'aborted',
};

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
export class GameMetricsService implements OnModuleInit, OnModuleDestroy {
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

  // Every counter at 0 from the start, for each game type, rated or not,
  // and ending: a series that first appears at 1 has no 0 before it, and
  // Prometheus's increase() and rate() would never count that first game.
  onModuleInit(): void {
    accountsCreated.add(0);
    guestsCreated.add(0);
    for (const gameType of GAME_TYPES) {
      movesPlayed.add(0, { 'cchess.game_type': gameType });
      for (const rated of [true, false]) {
        const attributes = gameAttributes({ gameType, rated });
        gamesStarted.add(0, attributes);
        for (const [reason, status] of Object.entries(ENDINGS)) {
          gamesEnded.add(0, {
            ...attributes,
            'cchess.status': status,
            'cchess.result_reason': reason,
          });
        }
      }
    }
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
