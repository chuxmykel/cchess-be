import { metrics } from '@opentelemetry/api';

// The app's own metrics, beside the ones the instrumentations make (HTTP,
// Postgres, Socket.IO, the event loop - telemetry/instrument.ts). Taken from
// OpenTelemetry's global meter, which is a no-op until instrument.ts has
// started the SDK - and that runs before this module is first imported
// (`node --import`), so with telemetry off every call here does nothing.
//
// Names follow OpenTelemetry's conventions (dotted, units apart); a
// Prometheus backend shows cchess.moves as cchess_moves_total, and
// cchess.move.duration as cchess_move_duration_seconds_*.

const meter = metrics.getMeter('cchess-be');

export const gamesStarted = meter.createCounter('cchess.games.started', {
  description: 'Games created, by game type and rated or casual.',
});

export const gamesEnded = meter.createCounter('cchess.games.ended', {
  description:
    'Games finished or aborted, by game type, rated or casual, and how they ended.',
});

export const movesPlayed = meter.createCounter('cchess.moves', {
  description: 'Moves played, by game type.',
});

export const accountsCreated = meter.createCounter('cchess.accounts.created', {
  description: 'Accounts signed up.',
});

export const guestsCreated = meter.createCounter('cchess.guests.created', {
  description: 'Guests started: a player trying the app without an account.',
});

export const moveDuration = meter.createHistogram('cchess.move.duration', {
  description:
    'How long the server takes over a move: from asking for it to its being applied, waiting for the game included.',
  unit: 's',
  advice: {
    // Bullet players notice tenths of a second.
    explicitBucketBoundaries: [
      0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
    ],
  },
});

export { meter };
