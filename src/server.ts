import 'dotenv/config';
import { env } from './config/env.js';
import app from './app.js';
import logger from './logger/index.js';

const port = parseInt(env.PORT, 10);

app.listen(port, () => {
  logger.info(
    { port, nodeEnv: process.env['NODE_ENV'] ?? 'development' },
    `AI Code Review Assistant listening on port ${port}`
  );
});
