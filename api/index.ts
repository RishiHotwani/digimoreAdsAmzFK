/** Vercel serverless entry: every /api/* and /health request is rewritten here (see vercel.json). */
import { app } from '../src/app';

export default app;
