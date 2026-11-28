import 'dotenv/config';
import express from 'express';
import { apiRouter } from '../server/routes/api.ts';
import { eventsRouter } from '../server/routes/eventsApi.ts';

const app = express();

app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

app.use('/api', apiRouter);
app.use('/api', eventsRouter);

export default app;
