/**
 * Monitoring Service
 * 
 * Background service that polls all running containers at a regular interval,
 * saves stats to the database, and sends alerts if containers are offline.
 */

'use strict';

const cron = require('node-cron');
const logger = require('../utils/logger');
const config = require('../config');
const containerService = require('./containerService');
const docker = require('./docker');
const db = require('../database/db');

class MonitoringService {
  constructor(client) {
    this.client = client;
    this.intervalId = null;
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    
    // Poll every 30 seconds (or configured interval)
    const seconds = Math.max(15, Math.floor(config.monitoring.intervalMs / 1000));
    
    // Use setInterval for sub-minute polling
    this.intervalId = setInterval(() => this.poll(), config.monitoring.intervalMs);
    
    // Also schedule daily cleanup of old stats at midnight
    this.cleanupJob = cron.schedule('0 0 * * *', () => this.cleanup());
    
    logger.info(`Monitoring service started (interval: ${seconds}s)`);
    
    // Run immediately on start
    setTimeout(() => this.poll(), 5000);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.cleanupJob) {
      this.cleanupJob.destroy();
    }
    this.running = false;
    logger.info('Monitoring service stopped');
  }

  async poll() {
    try {
      // Get all running containers from DB
      const containers = await db.getMany(
        "SELECT * FROM containers WHERE status = 'running' AND docker_id IS NOT NULL AND deleted_at IS NULL"
      );

      for (const container of containers) {
        try {
          const stats = await docker.getContainerStats(container.docker_id);
          
          // Save snapshot
          await containerService.saveStats(container.id, {
            ...stats,
            diskUsedGb: 0, // Docker stats don't include disk; requires separate df call
            diskTotalGb: container.disk_gb,
          });

          // Check for high resource usage and log warnings
          if (stats.memPercent > 90) {
            logger.warn(`High memory usage on ${container.name}: ${stats.memPercent.toFixed(1)}%`);
          }
          if (stats.cpuPercent > 95) {
            logger.warn(`High CPU usage on ${container.name}: ${stats.cpuPercent.toFixed(1)}%`);
          }

        } catch (err) {
          // Container may have stopped unexpectedly
          if (err.statusCode === 404 || err.message?.includes('No such container')) {
            logger.warn(`Container ${container.name} not found in Docker — marking as stopped`);
            await containerService.updateContainerStatus(container.id, 'stopped');
          } else {
            logger.debug(`Stats poll failed for ${container.name}: ${err.message}`);
          }
        }
      }
    } catch (err) {
      logger.error('Monitoring poll error:', err);
    }
  }

  async cleanup() {
    try {
      const deleted = await containerService.purgeOldStats(config.monitoring.historyHours);
      logger.info(`Monitoring cleanup: removed ${deleted} old stat records`);
    } catch (err) {
      logger.error('Monitoring cleanup error:', err);
    }
  }
}

module.exports = MonitoringService;
