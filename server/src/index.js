import './config/env.js';
import { isGoogleAuthConfigured } from './config/env.js';
import { createServer } from 'http';
import app from './app.js';
import { connectDB, closeDB } from './config/db.js';
import { initSocket } from './config/socket.js';
import logger from './utils/logger.js';
import { cleanupAbandonedDownloads } from './services/downloadWorkflow.service.js';
import { runSubscriptionReconciliation } from './services/subscriptionReconciliation.service.js';
import { recoverRetryableWebhookEvents } from './services/razorpayWebhook.service.js';
import { logStartupOtpReadiness } from './services/otpDelivery.service.js';

const PORT = process.env.PORT || 5000;
let httpServer;
let downloadCleanupTimer;
let subscriptionReconcileTimer;

// Connect to MongoDB then start server
connectDB()
  .then(() => {
    httpServer = createServer(app);

    // Attach Socket.IO to the HTTP server
    initSocket(httpServer);

    httpServer.listen(PORT, () => {
      logger.info(`🚀 Server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
      logger.info(`📡 Socket.IO ready`);
      if (isGoogleAuthConfigured()) {
        logger.info(`🔐 Google OAuth authentication service configured`);
      } else {
        logger.warn(`⚠️ Google OAuth Client ID not configured in server/.env`);
      }
      logStartupOtpReadiness();

      // Phase 5: Startup recovery of abandoned/interrupted download reservations
      cleanupAbandonedDownloads()
        .then((recovered) => {
          if (recovered > 0) {
            logger.info(`🔄 Recovered ${recovered} abandoned/interrupted download reservation(s) on startup`);
          }
        })
        .catch((err) => logger.error(`Download cleanup startup error: ${err.message}`));

      // Periodic recovery sweep every 15 minutes
      downloadCleanupTimer = setInterval(() => {
        cleanupAbandonedDownloads().catch((err) =>
          logger.error(`Periodic download cleanup error: ${err.message}`)
        );
      }, 15 * 60 * 1000);
      downloadCleanupTimer.unref();

      // Phase 6 Steps 5 & 7: Startup & periodic distributed reconciliation + webhook recovery every 15 minutes
      runSubscriptionReconciliation()
        .then((stats) => {
          if (stats?.updated > 0) {
            logger.info(`🔄 Reconciled ${stats.updated} subscription(s) on startup`);
          }
        })
        .catch((err) => logger.error(`Subscription reconciliation startup error: ${err.message}`));

      recoverRetryableWebhookEvents()
        .then((stats) => {
          if (stats?.recovered > 0) {
            logger.info(`🔄 Recovered ${stats.recovered} failed/stale webhook event(s) on startup`);
          }
        })
        .catch((err) => logger.error(`Webhook recovery startup error: ${err.message}`));

      subscriptionReconcileTimer = setInterval(() => {
        runSubscriptionReconciliation().catch((err) =>
          logger.error(`Periodic subscription reconciliation error: ${err.message}`)
        );
        recoverRetryableWebhookEvents().catch((err) =>
          logger.error(`Periodic webhook recovery error: ${err.message}`)
        );
      }, 15 * 60 * 1000);
      subscriptionReconcileTimer.unref();
    });
  })
  .catch((err) => {
    logger.error('Failed to connect to MongoDB:', err.message || err);
    process.exit(1);
  });

// Graceful shutdown handling
const gracefulShutdown = async (signal) => {
  logger.info(`Received ${signal}. Shutting down gracefully...`);
  if (httpServer) {
    httpServer.close(async () => {
      logger.info('HTTP server closed');
      await closeDB();
      process.exit(0);
    });
    // Force shutdown if cleanup takes longer than 10 seconds
    setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, 10000).unref();
  } else {
    await closeDB();
    process.exit(0);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (err) => {
  logger.error(`Unhandled Rejection: ${err?.stack || err?.message || err}`);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error(`Uncaught Exception: ${err?.stack || err?.message || err}`);
  process.exit(1);
});
