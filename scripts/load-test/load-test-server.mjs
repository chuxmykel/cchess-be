// Spawns and tears down the real server as a child process for
// load-test.mjs - isolated here so load-test.mjs's main() reads as the
// simulation flow, not process plumbing. load-test-remote.mjs has no use
// for this (it drives an already-running server it doesn't own).
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

function sampleRss(pid) {
  // Diagnostic only (server memory sampling) - must never abort the actual
  // load test, e.g. if this client process itself is under fd pressure from
  // thousands of open sockets and spawn() throws synchronously (EBADF). A
  // synchronous throw inside a Promise executor auto-rejects the promise
  // rather than escaping it, so the catch has to be in here, not around
  // the `new Promise(...)` call at the call site.
  return new Promise((resolve) => {
    try {
      const ps = spawn('ps', ['-o', 'rss=', '-p', String(pid)]);
      let out = '';
      ps.stdout.on('data', (d) => (out += d));
      ps.on('close', () => resolve(Number(out.trim()) || 0));
      ps.on('error', () => resolve(0));
    } catch {
      resolve(0);
    }
  });
}

/** Creates or updates the database's schema, since the server doesn't. The
 * CLI reads only the environment; --env-file leaves DB_NAME, already set. */
function migrate(dbName) {
  execFileSync(
    'node',
    [
      '--env-file=.env',
      'node_modules/typeorm/cli.js',
      'migration:run',
      '-d',
      'dist/database/data-source.js',
    ],
    { env: { ...process.env, DB_NAME: dbName }, stdio: ['ignore', 'ignore', 'inherit'] },
  );
}

/**
 * Migrates the database, then boots `node dist/main.js` as a child process
 * with load-test env vars, capturing its combined stdout/stderr for post-mortem diagnostics. Returns
 * a handle rather than the raw child process: `getRss()` (current resident
 * memory), `getLog()` (everything printed so far), and `teardown()`
 * (persists the log to disk, sends SIGTERM, and waits for the port to
 * actually free up before returning - a load test run back-to-back against
 * the same port can otherwise race the previous instance's shutdown).
 */
export function spawnLoadTestServer({ port, dbName }) {
  migrate(dbName);
  const proc = spawn('node', ['dist/main.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      DB_NAME: dbName,
      JWT_ACCESS_SECRET: 'load-test',
      JWT_REFRESH_SECRET: 'load-test',
      // Whatever the dev .env holds: every guest signs up from this one
      // address, nothing here reaches lichess or sends email, and the
      // script plays from the usual position.
      AUTH_RATE_LIMITS: 'false',
      LICHESS_TOKEN: '',
      EXPLORER_MAINTENANCE: 'false',
      RESEND_API_KEY: '',
      GAME_START_FEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));

  return {
    pid: proc.pid,
    getLog: () => log,
    getRss: () => sampleRss(proc.pid),
    async teardown() {
      writeFileSync('scripts/load-test/.last-load-test-server.log', log);
      proc.kill('SIGTERM');
      await sleep(300);
    },
  };
}
