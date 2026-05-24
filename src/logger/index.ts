import pino from 'pino';

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  redact: {
    paths: [
      // Token fields
      'GITHUB_TOKEN',
      'GITLAB_TOKEN',
      'token',
      'accessToken',
      'access_token',
      // API key fields
      'OPENAI_API_KEY',
      'apiKey',
      'api_key',
      // Authorization headers
      'req.headers.authorization',
      'req.headers["x-hub-signature-256"]',
      'req.headers["x-gitlab-token"]',
    ],
    censor: '[REDACTED]',
  },
});

export default logger;
