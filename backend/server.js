import dotenv from 'dotenv';
import http from 'node:http';
import mongoose from 'mongoose';
import fs from 'node:fs';
import connectDB from './config/db.js';
import { createApp } from './app.js';
import { sendDueReminders } from './controllers/admin.banks.controller.js';
import { closeSocket, initSocket } from './realtime/socket.js';
import { assertProductionSecrets } from './utils/secrets.js';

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
// Production emails must link to the real site, so APP_URL cannot fall back to a local default.
if (process.env.NODE_ENV === 'production' && !process.env.APP_URL) {
  throw new Error('APP_URL environment variable is required in production');
}
// Production needs its own refresh secret; the derived fallback is for local development only.
if (process.env.NODE_ENV === 'production' && !process.env.JWT_REFRESH_SECRET) {
  throw new Error('JWT_REFRESH_SECRET environment variable is required in production');
}
assertProductionSecrets();

// 2. Establish connection to your MongoDB Cluster
connectDB();

// Licence renewal reminders: checked at start-up, then hourly.
const remind = () => sendDueReminders().catch((error) => console.error('Renewal reminder run failed:', error));
mongoose.connection.once('open', () => {
  remind();
  setInterval(remind, 60 * 60 * 1000).unref();
});

const app = createApp();
const httpServer = http.createServer(app);
initSocket(httpServer);

// ==========================================
// ENGINE SPIN-UP & GRACEFUL SHUTDOWN
// ==========================================
const PORT = process.env.PORT || 5000;

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`System server runtime initialized on port ${PORT}`);
});

// Handle graceful termination process signals
['SIGINT', 'SIGTERM'].forEach((signal) => {
  process.once(signal, () => {
    console.log(`${signal} signal received: closing HTTP server and database connections`);
    Promise.resolve(closeSocket()).finally(() => {
      httpServer.close(async () => {
        await mongoose.connection.close();
        console.log('HTTP server and database connections successfully closed');
        process.exit(0);
      });
    });
  });
});
