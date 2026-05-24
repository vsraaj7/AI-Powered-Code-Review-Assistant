import { Router } from 'express';
import express from 'express';
import crypto from 'crypto';
import logger from '../logger/index.js';
import type { WebhookEvent } from './types.js';

const VALID_ACTIONS = new Set(['open', 'update', 'reopen']);

function verifyToken(secret: string, tokenHeader: string | undefined): boolean {
  if (!tokenHeader) {
    return false;
  }

  // Use timingSafeEqual to prevent timing attacks
  try {
    const secretBuf = Buffer.from(secret, 'utf8');
    const tokenBuf = Buffer.from(tokenHeader, 'utf8');
    if (secretBuf.length !== tokenBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(secretBuf, tokenBuf);
  } catch {
    return false;
  }
}

export function createGitlabRouter(enqueueJob: (event: WebhookEvent) => void): Router {
  const router = Router();

  // Use express.json() since GitLab uses a simple token header (not HMAC over body)
  router.post('/', express.json(), (req, res) => {
    const secret = process.env['GITLAB_WEBHOOK_SECRET'];

    if (!secret) {
      logger.error('GITLAB_WEBHOOK_SECRET is not set');
      res.status(500).send('Server misconfiguration');
      return;
    }

    const tokenHeader = req.headers['x-gitlab-token'] as string | undefined;

    if (!verifyToken(secret, tokenHeader)) {
      logger.warn({ tokenHeader: '[REDACTED]' }, 'GitLab webhook token validation failed');
      res.status(401).send('Invalid token');
      return;
    }

    const payload = req.body as Record<string, unknown>;

    // Only process merge_request events
    if (payload['object_kind'] !== 'merge_request') {
      res.status(200).send('OK');
      return;
    }

    const objectAttributes = payload['object_attributes'] as Record<string, unknown> | undefined;
    const action = objectAttributes?.['action'] as string | undefined;

    // Only process relevant MR actions
    if (!action || !VALID_ACTIONS.has(action)) {
      res.status(200).send('OK');
      return;
    }

    const project = payload['project'] as Record<string, unknown> | undefined;
    const lastCommit = objectAttributes?.['last_commit'] as Record<string, unknown> | undefined;
    const diffRefs = objectAttributes?.['diff_refs'] as Record<string, unknown> | undefined;

    const event: WebhookEvent = {
      platform: 'gitlab',
      repositoryId: String(project?.['id']),
      prNumber: objectAttributes?.['iid'] as number,
      headSha: lastCommit?.['id'] as string,
      baseSha: (diffRefs?.['base_sha'] as string | undefined) ?? '',
      action: action as 'open' | 'update' | 'reopen',
      rawPayload: payload,
    };

    logger.info(
      { repositoryId: event.repositoryId, prNumber: event.prNumber, action: event.action },
      'GitLab webhook event received, enqueueing review job'
    );

    enqueueJob(event);

    res.status(200).send('OK');
  });

  return router;
}
