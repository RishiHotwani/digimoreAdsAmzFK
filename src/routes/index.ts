import { Router } from 'express';
import { profilesRouter } from '../modules/profiles/profiles.routes';
import { reportsRouter } from '../modules/reports/reports.routes';

export const apiRouter = Router();
apiRouter.use('/profiles', profilesRouter);
apiRouter.use('/reports', reportsRouter);
