import { DataSource } from 'typeorm';

import { requireEnvFileValue } from './vitest.env.js';

/** Brings the test database up to date before any spec: the app doesn't run
 * migrations itself, and the integration specs don't boot it. They're read
 * from dist/, so build first (`npm run build`, or a running start:dev). */
export default async function migrateTestDatabase(): Promise<void> {
  const dataSource = new DataSource({
    type: 'postgres',
    host: requireEnvFileValue('TEST_DB_HOST'),
    port: Number(requireEnvFileValue('TEST_DB_PORT')),
    username: requireEnvFileValue('TEST_DB_USERNAME'),
    password: requireEnvFileValue('TEST_DB_PASSWORD'),
    database: requireEnvFileValue('TEST_DB_NAME'),
    // Not for the migrations themselves: TypeORM makes the uuid extension they
    // need only when it sees an entity with a uuid column.
    entities: ['dist/**/*.entity.js'],
    migrations: ['dist/database/migrations/*.js'],
  });
  await dataSource.initialize();
  try {
    // An empty list is a missing build, which would pass here and then fail
    // every spec on a table that isn't there.
    if (dataSource.migrations.length === 0) {
      throw new Error('No migrations in dist/ - run `npm run build` first');
    }
    await dataSource.runMigrations();
  } finally {
    await dataSource.destroy();
  }
}
