import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createGitlabRouter } from '../../src/webhooks/gitlab.js';
import type { WebhookEvent } from '../../src/webhooks/types.js';

const TEST_SECRET = 'test-gitlab-webhook-secret';

function buildApp(enqueueJob: (event: WebhookEvent) => void) {
  const app = express();
  app.use('/webhooks/gitlab', createGitlabRouter(enqueueJob));
  return app;
}

const mrPayload = {
  object_kind: 'merge_request',
  project: { id: 123 },
  object_attributes: {
    iid: 42,
    action: 'open',
    last_commit: { id: 'abc123def456' },
    diff_refs: { base_sha: 'base000sha' },
  },
};

describe('GitLab webhook handler', () => {
  beforeEach(() => {
    process.env['GITLAB_WEBHOOK_SECRET'] = TEST_SECRET;
  });

  describe('token validation', () => {
    it('accepts a request with a matching X-Gitlab-Token header', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(mrPayload);

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('rejects a request with an incorrect token', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', 'wrong-secret')
        .send(mrPayload);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('rejects a request with a missing X-Gitlab-Token header', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .send(mrPayload);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('rejects a request with an empty token header', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', '')
        .send(mrPayload);

      expect(res.status).toBe(401);
      expect(enqueueJob).not.toHaveBeenCalled();
    });
  });

  describe('event filtering', () => {
    it('enqueues a job for "open" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send({ ...mrPayload, object_attributes: { ...mrPayload.object_attributes, action: 'open' } });

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('enqueues a job for "update" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send({ ...mrPayload, object_attributes: { ...mrPayload.object_attributes, action: 'update' } });

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('enqueues a job for "reopen" action', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send({ ...mrPayload, object_attributes: { ...mrPayload.object_attributes, action: 'reopen' } });

      expect(res.status).toBe(200);
      expect(enqueueJob).toHaveBeenCalledOnce();
    });

    it('returns 200 without enqueueing for "close" action (no-op)', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send({ ...mrPayload, object_attributes: { ...mrPayload.object_attributes, action: 'close' } });

      expect(res.status).toBe(200);
      expect(enqueueJob).not.toHaveBeenCalled();
    });

    it('returns 200 without enqueueing for non-merge_request events', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const pushPayload = { object_kind: 'push', project: { id: 123 } };

      const res = await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(pushPayload);

      expect(res.status).toBe(200);
      expect(enqueueJob).not.toHaveBeenCalled();
    });
  });

  describe('WebhookEvent payload extraction', () => {
    it('extracts the correct fields from the GitLab MR payload', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(mrPayload);

      expect(enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining<Partial<WebhookEvent>>({
          platform: 'gitlab',
          repositoryId: '123',
          prNumber: 42,
          headSha: 'abc123def456',
          baseSha: 'base000sha',
          action: 'open',
        })
      );
    });

    it('uses empty string for baseSha when diff_refs is absent', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);
      const payloadNoDiffRefs = {
        ...mrPayload,
        object_attributes: {
          iid: 7,
          action: 'open',
          last_commit: { id: 'headsha' },
          // no diff_refs
        },
      };

      await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(payloadNoDiffRefs);

      const event = enqueueJob.mock.calls[0]?.[0] as WebhookEvent;
      expect(event.baseSha).toBe('');
    });

    it('converts numeric project ID to string for repositoryId', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(mrPayload);

      const event = enqueueJob.mock.calls[0]?.[0] as WebhookEvent;
      expect(typeof event.repositoryId).toBe('string');
      expect(event.repositoryId).toBe('123');
    });

    it('includes the full raw payload in the event', async () => {
      const enqueueJob = vi.fn();
      const app = buildApp(enqueueJob);

      await request(app)
        .post('/webhooks/gitlab')
        .set('Content-Type', 'application/json')
        .set('X-Gitlab-Token', TEST_SECRET)
        .send(mrPayload);

      const event = enqueueJob.mock.calls[0]?.[0] as WebhookEvent;
      expect(event.rawPayload).toMatchObject(mrPayload);
    });
  });
});
