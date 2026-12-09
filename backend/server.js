import express from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import morgan from 'morgan';
import mongoose from 'mongoose';
import cookieParser from 'cookie-parser'
import swaggerUi from 'swagger-ui-express'
import authRoutes from './routes/auth.routes.js'
import adminRoutes from './routes/admin.routes.js'
import bankRoutes from './routes/bank.routes.js'
import agentRoutes from './routes/agent.routes.js'
import uploadRoutes from './routes/upload.routes.js'
import otpRoutes from './routes/otp.routes.js'
import fs from 'node:fs';
import connectDB from './config/db.js';
import { HTTP_STATUS } from './constants/httpConstants.js';

// 1. Initialize environmental configurations
const envPath = fs.existsSync('.env.local')
  ? '.env.local'
  : fs.existsSync('backend/.env.local')
    ? 'backend/.env.local'
    : '.env';
dotenv.config({ path: envPath });

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}
if (!process.env.OTP_SECRET) {
  throw new Error('OTP_SECRET environment variable is required');
}

// 2. Establish connection to your MongoDB Cluster
connectDB();

const app = express();
// Trust the first reverse proxy (load balancer / Nginx / Render / Cloudflare) so rate limiters use the client's IP.
app.set('trust proxy', 1);
// Enable Cross-Origin Resource Sharing for your Vite React frontend
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:5173',
  credentials: true
}));

// HTTP Request logging logger for development transparency
if (process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) {
  app.use(morgan('dev'));
}

// Built-in Request Body Parsers (Transforms inbound JSON stream payloads)
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/bank', bankRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/otp', otpRoutes);

// API documentation (Swagger UI). Disabled in production so the route map is not public.
if (process.env.NODE_ENV !== 'production') {
  const openapiSpec = JSON.parse(fs.readFileSync(new URL('./docs/openapi.json', import.meta.url), 'utf8'));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec, { customSiteTitle: 'Billsr API' }));
}

// ==========================================
// ROUTE REGISTRATION POINT
// ==========================================
app.get('/health', (req, res) => {
  res.status(HTTP_STATUS.OK).json({
    status: 'healthy',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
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

// ==========================================
// ENGINE SPIN-UP & GRACEFUL SHUTDOWN
// ==========================================
const PORT = process.env.PORT || 5000;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`System server runtime initialized on port ${PORT}`);
});

// Handle graceful termination process signals
['SIGINT', 'SIGTERM'].forEach((signal) => {
  process.once(signal, () => {
    console.log(`${signal} signal received: closing HTTP server and database connections`);
    server.close(async () => {
      await mongoose.connection.close();
      console.log('HTTP server and database connections successfully closed');
      process.exit(0);
    });
  });
});
