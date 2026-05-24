import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import { createGithubRouter } from '../../src/webhooks/github.js';
import type { WebhookEvent } from '../../src/webhooks/types.js';

const TEST_SECRET = 'test-webhook-secret';

function signPayload(secret: string, body: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(Buffer.from(body)).digest('hex')}`;
}

function buildApp(enqueueJob: (event: WebhookEvent) => void) {
  const app = express();
  app.use('/webhooks/github', createGithubRouter(enqueueJob));
  return app;
}

const prPayload = {
  action: 'opened',
  pull_request: {
    number: 42,
    head: { sha: 'abc123' },
    base: { sha: 'def456' },
  },
  repository: {
    full_name: 'owner/repo',
  },
};

describe('GitHub webhook handler', () => {
  beforeEach(() => {
    process.env['GITHUB_WEBHOOK_SECRET'] = TEST_SECRET;
  });

  describe('signature validation', () => {
    it('accepts a request with a valid HMAC-SHA256 signature', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('rejects a request with a tampered payload (wrong signature)', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);
      const sig = signPayload(TEST_SECRET, body);
      const tamperedBody = JSON.stringify({ ...prPayload, action: 'closed' });

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(tamperedBody);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('rejects a request with an incorrect secret', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);
      const sig = signPayload('wrong-secret', body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('rejects a request with a missing X-Hub-Signature-256 header', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .send(body);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('rejects a request with an empty body and valid signature for empty body', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = '';
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      // Empty body is not valid JSON, so it should return 400
      expect(res.status).toBe(400);
      expect(enqueueJob).not.toHaveBeenCalled();
    });
  });

  describe('event filtering', () => {
    it('enqueues a job for "opened" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify({ ...prPayload, action: 'opened' });
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('enqueues a job for "synchronize" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify({ ...prPayload, action: 'synchronize' });
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('enqueues a job for "reopened" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify({ ...prPayload, action: 'reopened' });
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('returns 200 without enqueueing for "closed" action (no-op)', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify({ ...prPayload, action: 'closed' });
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('returns 200 without enqueueing for non-PR events (no pull_request field)', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const pushPayload = { action: 'push', repository: { full_name: 'owner/repo' } };
      const body = JSON.stringify(pushPayload);
      const sig = signPayload(TEST_SECRET, body);

      const res = await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(res.status).toBe(200);
      expect(enqueueJob).not.toHaveBeenCalled();
    });
  });

  describe('WebhookEvent payload extraction', () => {
    it('extracts the correct fields from the GitHub payload', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);
      const sig = signPayload(TEST_SECRET, body);

      await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      expect(enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining<Partial<WebhookEvent>>({
          platform: 'github',
          repositoryId: 'owner/repo',
          prNumber: 42,
          headSha: 'abc123',
          baseSha: 'def456',
          action: 'opened',
        })
      );
    });

    it('includes the full raw payload in the event', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const body = JSON.stringify(prPayload);
      const sig = signPayload(TEST_SECRET, body);

      await request(app)
        .post('/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);

      const event = enqueueJob.mock.calls[0]?.[0] as WebhookEvent;
      expect(event.rawPayload).toMatchObject(prPayload);
    });
  });
});
