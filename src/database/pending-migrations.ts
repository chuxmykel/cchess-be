import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';

/**
 * Warns when the database lacks migrations this build has. The server never
 * runs them itself - a deploy does, before it starts (cchess-infra's
 * `migrate`), and `npm run migration:run` in dev - so without this a
 * forgotten one shows only as a failing query. Only a warning: whatever
 * doesn't need the missing schema still works.
 */
export async function warnOfPendingMigrations(
  dataSource: Pick<DataSource, 'showMigrations'>,
  logger: Pick<Logger, 'warn'> = new Logger('Migrations'),
): Promise<void> {
  if (await dataSource.showMigrations()) {
    logger.warn(
      "The database has migrations pending - run 'npm run migration:run'",
    );
  }
}
