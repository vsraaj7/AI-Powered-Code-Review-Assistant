import type { Request, Response } from 'express';
import OpenAI from 'openai';
import logger from '../logger/index.js';

// Cache the OpenAI reachability check for 30 seconds
let lastCheckTime = 0;
let lastCheckResult: { reachable: boolean; reason?: string } = { reachable: true };
const CACHE_TTL_MS = 30_000;

async function checkOpenAIReachability(): Promise<{ reachable: boolean; reason?: string }> {
  const now = Date.now();
  if (now - lastCheckTime < CACHE_TTL_MS) {
    return lastCheckResult;
  }

  try {
    const client = new OpenAI({ apiKey: process.env['OPENAI_API_KEY'] });
    // Use a lightweight call to check reachability — list models
    await client.models.list();
    lastCheckResult = { reachable: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Unknown error';
    lastCheckResult = { reachable: false, reason };
    logger.warn({ reason }, 'OpenAI reachability check failed');
  }

  lastCheckTime = Date.now();
  return lastCheckResult;
}

export async function healthHandler(req: Request, res: Response): Promise<void> {
  const check = await checkOpenAIReachability();

  if (check.reachable) {
    res.status(200).json({ status: 'ok' });
  } else {
    res.status(503).json({ status: 'degraded', reason: check.reason });
  }
}
