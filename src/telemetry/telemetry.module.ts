import { Module } from '@nestjs/common';

import { GamesModule } from '../games/games.module.js';
import { MatchmakingModule } from '../matchmaking/matchmaking.module.js';
import { GameMetricsService } from './game-metrics.service.js';

/** The app's own metrics (docs/observability.md). The SDK itself is
 * started before the app, by instrument.ts. */
@Module({
  imports: [GamesModule, MatchmakingModule],
  providers: [GameMetricsService],
})
export class TelemetryModule {}
