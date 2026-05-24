import express from 'express';
import pinoHttp from 'pino-http';
import { createWebhookRouter } from './webhooks/index.js';
import { healthHandler } from './health/index.js';
import logger from './logger/index.js';

const app = express();

// Configure pino-http request logging middleware
// eslint-disable-next-line @typescript-eslint/no-explicit-any
app.use((pinoHttp as any)({ logger }));

// Register webhook routes
app.use('/webhooks', createWebhookRouter());

// Register health check route
app.get('/health', healthHandler);

export default app;
