import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { vi } from 'vitest';

import { AppModule } from '../../src/app.module.js';
import { truncateAllTables } from './db.js';

/** The whole app, on the test database. `configure` can swap providers -
 * a fake lichess, say. */
export async function createTestApp(
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (
    builder,
  ) => builder,
): Promise<INestApplication> {
  const moduleRef = await configure(
    Test.createTestingModule({ imports: [AppModule] }),
  ).compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();
  await truncateAllTables(app.get(DataSource));
  return app;
}

/** Like createTestApp, but actually bound to a real port - needed for Socket.IO tests. */
export async function createListeningTestApp(): Promise<{
  app: INestApplication;
  baseUrl: string;
}> {
  const app = await createTestApp();
  await app.listen(0);
  const address = app.getHttpServer().address();
  const port = typeof address === 'string' ? address : address.port;
  return { app, baseUrl: `http://localhost:${port}` };
}

export interface RegisteredUser {
  accessToken: string;
  userId: string;
  username: string;
}

export async function registerUser(
  app: INestApplication,
  usernameSuffix: string,
): Promise<RegisteredUser> {
  const request = (await import('supertest')).default;
  const username = `user_${usernameSuffix}`;
  const res = await request(app.getHttpServer())
    .post('/auth/register')
    .send({
      username,
      email: `${username}@example.com`,
      password: 'password123',
      acceptTerms: true,
    })
    .expect(201);
  return {
    accessToken: res.body.accessToken,
    userId: res.body.user.id,
    username,
  };
}

/** Sends a friend request from one user and accepts it as the other. */
export async function makeFriends(
  app: INestApplication,
  requester: RegisteredUser,
  addressee: RegisteredUser,
): Promise<void> {
  const request = (await import('supertest')).default;
  const sent = await request(app.getHttpServer())
    .post('/friends/requests')
    .set('Authorization', `Bearer ${requester.accessToken}`)
    .send({ username: addressee.username })
    .expect(201);
  await request(app.getHttpServer())
    .post(`/friends/requests/${sent.body.id}/accept`)
    .set('Authorization', `Bearer ${addressee.accessToken}`)
    .expect(201);
}

/** Runs `accept` - accepting a challenge sent for random colors, a rated
 * one's only kind - with the coin landing on the challenger as white. */
export async function challengerAsWhite<T>(
  accept: () => PromiseLike<T>,
): Promise<T> {
  const coin = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    return await accept();
  } finally {
    coin.mockRestore();
  }
}
