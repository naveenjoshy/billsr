import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import cookieParser from 'cookie-parser';
import swaggerUi from 'swagger-ui-express';
import fs from 'node:fs';
import authRoutes from './routes/auth.routes.js';
import adminRoutes from './routes/admin.routes.js';
import bankRoutes from './routes/bank.routes.js';
import agentRoutes from './routes/agent.routes.js';
import uploadRoutes from './routes/upload.routes.js';
import otpRoutes from './routes/otp.routes.js';
import customerRoutes from './routes/customer.routes.js';
import { HTTP_STATUS } from './constants/httpConstants.js';
import { requireEnglishInput } from './middleware/englishOnly.js';

// Builds the Express app without listening or connecting to the database,
// so tests can drive it with Supertest. server.js owns startup.
export function createApp() {
  const app = express();
  // Number of reverse proxies in front of the app (Nginx = 1; Cloudflare then Nginx = 2), so rate limiters see the client's IP.
  // Unset means one proxy; 0 means none.
  const proxyHops = Number(process.env.TRUST_PROXY_HOPS || 1);
  app.set('trust proxy', Number.isInteger(proxyHops) ? proxyHops : 1);
  // Enable Cross-Origin Resource Sharing for your Vite React frontend
  app.use(cors({
    origin: process.env.CLIENT_URL || 'http://localhost:5173',
    credentials: true
  }));

  // Security headers (HSTS, no sniffing, no framing). Swagger UI in development needs inline scripts the default policy blocks, so it is skipped there.
  const securityHeaders = helmet()
  app.use((req, res, next) => (req.path.startsWith('/api/docs') ? next() : securityHeaders(req, res, next)))

  // HTTP Request logging logger for development transparency
  if (process.env.NODE_ENV === 'development') {
    app.use(morgan('dev'));
  }

  // Built-in Request Body Parsers (Transforms inbound JSON stream payloads)
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(requireEnglishInput);

  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/bank', bankRoutes);
  app.use('/api/agent', agentRoutes);
  app.use('/api/uploads', uploadRoutes);
  app.use('/api/otp', otpRoutes);
  app.use('/api/customer', customerRoutes);

  // API documentation (Swagger UI). Only on when explicitly in development, so a missing NODE_ENV never exposes the route map.
  if (process.env.NODE_ENV === 'development') {
    const openapiSpec = JSON.parse(fs.readFileSync(new URL('./docs/openapi.json', import.meta.url), 'utf8'));
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec, { customSiteTitle: 'Billsr API' }));
  }

  // ==========================================
  // ROUTE REGISTRATION POINT
  // ==========================================
  app.get('/health', (req, res) => {
    const connected = mongoose.connection.readyState === 1
    res.status(connected ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE).json({
      status: connected ? 'healthy' : 'unhealthy',
      database: connected ? 'connected' : 'disconnected',
      timestamp: new Date()
    });
  });

  // ==========================================
  // CATCH-ALL ERROR HANDLING ENGINE
  // ==========================================

  // 404 Route handler for unrecognized paths
  app.use((_req, res, next) => {
    const error = new Error('Resource not found');
    res.status(HTTP_STATUS.NOT_FOUND);
    next(error);
  });

  // Global Fallback execution crash barrier
  app.use((err, _req, res, _next) => {
    const statusCode = err?.type === 'entity.parse.failed'
      ? HTTP_STATUS.BAD_REQUEST
      : res.statusCode === HTTP_STATUS.OK
        ? HTTP_STATUS.INTERNAL_SERVER_ERROR
        : res.statusCode;
    if (statusCode >= 500) {
      console.error('Unhandled server error:', err);
    }
    const safeMessage = err?.type === 'entity.parse.failed'
      ? 'Invalid JSON payload'
      : statusCode >= 500
        ? 'Internal server error'
        : statusCode === HTTP_STATUS.NOT_FOUND
          ? 'Resource not found'
          : err.message;
    res.status(statusCode).json({ message: safeMessage });
  });

  return app;
}
