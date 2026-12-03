import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { GamesModule } from '../games/games.module.js';
import { MatchmakingModule } from '../matchmaking/matchmaking.module.js';
import { User } from '../users/entities/user.entity.js';
import { GameMetricsService } from './game-metrics.service.js';
import { PlayerMetricsService } from './player-metrics.service.js';

/** The app's own metrics (docs/observability.md). The SDK itself is
 * started before the app, by instrument.ts. */
@Module({
  imports: [GamesModule, MatchmakingModule, TypeOrmModule.forFeature([User])],
  providers: [GameMetricsService, PlayerMetricsService],
})
export class TelemetryModule {}
