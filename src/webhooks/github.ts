import { Router } from 'express';
import express from 'express';
import crypto from 'crypto';
import logger from '../logger/index.js';
import type { WebhookEvent } from './types.js';

const VALID_ACTIONS = new Set(['opened', 'synchronize', 'reopened']);

function verifySignature(secret: string, rawBody: Buffer, signatureHeader: string | undefined): boolean {
  if (!signatureHeader) {
    return false;
  }

  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;

  // Use timingSafeEqual to prevent timing attacks
  try {
    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(signatureHeader, 'utf8');
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

export function createGithubRouter(enqueueJob: (event: WebhookEvent) => void): Router {
  const router = Router();

  // Use express.raw to get the raw body as a Buffer for HMAC validation
  router.post('/', express.raw({ type: 'application/json' }), (req, res) => {
    const secret = process.env['GITHUB_WEBHOOK_SECRET'];

    if (!secret) {
      logger.error('GITHUB_WEBHOOK_SECRET is not set');
      res.status(500).send('Server misconfiguration');
      return;
    }

    const rawBody = req.body as Buffer;
    const signatureHeader = req.headers['x-hub-signature-256'] as string | undefined;

    if (!verifySignature(secret, rawBody, signatureHeader)) {
      logger.warn({ signatureHeader: '[REDACTED]' }, 'GitHub webhook signature validation failed');
      res.status(401).send('Invalid signature');
      return;
    }

    // Parse the JSON body after signature validation
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch (err) {
      logger.error({ err }, 'Failed to parse GitHub webhook payload as JSON');
      res.status(400).send('Invalid JSON payload');
      return;
    }

    const action = payload['action'] as string | undefined;
    const pullRequest = payload['pull_request'] as Record<string, unknown> | undefined;

    // Only process PR events with relevant actions
    if (!pullRequest || !action || !VALID_ACTIONS.has(action)) {
      res.status(200).send('OK');
      return;
    }

    const repository = payload['repository'] as Record<string, unknown> | undefined;
    const head = pullRequest['head'] as Record<string, unknown> | undefined;
    const base = pullRequest['base'] as Record<string, unknown> | undefined;

    const event: WebhookEvent = {
      platform: 'github',
      repositoryId: repository?.['full_name'] as string,
      prNumber: pullRequest['number'] as number,
      headSha: head?.['sha'] as string,
      baseSha: base?.['sha'] as string,
      action: action as 'opened' | 'synchronize' | 'reopened',
      rawPayload: payload,
    };

    logger.info(
      { repositoryId: event.repositoryId, prNumber: event.prNumber, action: event.action },
      'GitHub webhook event received, enqueueing review job'
    );

    enqueueJob(event);

    res.status(200).send('OK');
  });

  return router;
}
