import { Router } from 'express';
import { authRouter } from '../modules/auth/auth.routes';
import { loadSession, requireAuth, requireRole } from '../modules/auth/auth.middleware';
import { cogsRouter } from '../modules/cogs/cogs.routes';
import { retailRouter } from '../modules/retail/retail.routes';
import { adStatementsRouter } from '../modules/ad-statements/ad-statements.routes';
import { dashboardRouter } from '../modules/dashboard/dashboard.routes';
import { alertsRouter } from '../modules/alerts/alerts.routes';
import { guidanceRouter, pnlRouter } from '../modules/pnl/pnl.routes';

/** Browser API: session-cookie auth, role checks on every router. */
export const v1Router = Router();
v1Router.use(loadSession);
v1Router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
v1Router.use('/auth', authRouter);
v1Router.use('/dashboard', requireRole('director', 'ads_manager'), dashboardRouter);
v1Router.use('/alerts', requireRole('director', 'ads_manager'), alertsRouter);
v1Router.use('/retail', requireRole('director', 'ads_manager'), retailRouter);
v1Router.use('/ad-statements', requireRole('director', 'ads_manager'), adStatementsRouter);
v1Router.use('/admin/cogs', requireRole('director'), cogsRouter);
// Order matters: the both-roles guidance path must be mounted before the Director-only /pnl prefix.
v1Router.use('/pnl/guidance', requireRole('director', 'ads_manager'), guidanceRouter);
v1Router.use('/pnl', requireRole('director'), pnlRouter);
v1Router.use(requireAuth, (_req, res) => { res.status(404).json({ error: 'Not found' }); });
