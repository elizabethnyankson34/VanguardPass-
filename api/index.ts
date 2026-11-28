import 'dotenv/config';
import express from 'express';
import { apiRouter } from '../server/routes/api.ts';
import { eventsRouter } from '../server/routes/eventsApi.ts';

const app = express();

app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

// Reconstruct original /api/* path if Vercel rewrite passes __vercel_path
app.use((req, _res, next) => {
  const vercelPath = req.query.__vercel_path;
  if (typeof vercelPath === 'string' && vercelPath.length > 0 && req.url.startsWith('/api/index')) {
    const parsed = new URL(req.url, 'http://localhost');
    parsed.searchParams.delete('__vercel_path');
    const qs = parsed.searchParams.toString();
    req.url = `/api/${vercelPath}${qs ? `?${qs}` : ''}`;
  }
  next();
});

app.use('/api', apiRouter);
app.use('/api', eventsRouter);

export default app;
