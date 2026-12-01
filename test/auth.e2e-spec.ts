import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from './utils/app.js';

describe('Auth (e2e)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('registers, logs in, refreshes, and logs out', async () => {
    const register = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: 'carol',
        email: 'carol@example.com',
        password: 'password123',
        acceptTerms: true,
      })
      .expect(201);

    expect(register.body.user.username).toBe('carol');
    expect(register.body.user.ratings).toHaveLength(5);

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ usernameOrEmail: 'carol', password: 'password123' })
      .expect(200);

    const me = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(me.body.username).toBe('carol');

    const refreshed = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(200);
    expect(refreshed.body.accessToken).toBeTruthy();

    // The old refresh token was rotated out - reusing it should fail now.
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(401);

    await request(app.getHttpServer())
      .post('/auth/logout')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(204);

    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(401);
  });

  it('lets only one of several refreshes sent at once use the token', async () => {
    const guest = await request(app.getHttpServer())
      .post('/auth/guest')
      .expect(200);

    const refreshes = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app.getHttpServer())
          .post('/auth/refresh')
          .send({ refreshToken: guest.body.refreshToken }),
      ),
    );

    const statuses = refreshes.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.filter((status) => status === 401)).toHaveLength(9);
  });

  it('rejects duplicate usernames and wrong passwords', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: 'dave',
        email: 'dave@example.com',
        password: 'password123',
        acceptTerms: true,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: 'dave',
        email: 'dave2@example.com',
        password: 'password123',
        acceptTerms: true,
      })
      .expect(409);

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ usernameOrEmail: 'dave', password: 'wrong-password' })
      .expect(401);
  });

  it('needs the terms accepted to sign up, and records it', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: 'erin',
        email: 'erin@example.com',
        password: 'password123',
      })
      .expect(400);
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: 'erin',
        email: 'erin@example.com',
        password: 'password123',
        acceptTerms: true,
      })
      .expect(201);
    expect(res.body.user.termsAccepted).toBe(true);

    const guest = await request(app.getHttpServer())
      .post('/auth/guest')
      .expect(200);
    expect(guest.body.user.termsAccepted).toBe(false);
    await request(app.getHttpServer())
      .post('/users/me/terms')
      .set('Authorization', `Bearer ${guest.body.accessToken}`)
      .expect(204);
  });

  it('logs in as a guest with no email/password', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/guest')
      .expect(200);
    expect(res.body.user.isGuest).toBe(true);
    expect(res.body.user.username).toMatch(/^guest_/);
  });

  it('rejects requests without a token', async () => {
    await request(app.getHttpServer()).get('/users/me').expect(401);
  });
});
