/**
 * Container Database Service
 * Handles all DB operations for containers, SSH credentials, and port allocation
 */

'use strict';

const db = require('../database/db');
const { encrypt, decrypt, generatePassword, generateId } = require('../utils/encryption');
const bcrypt = require('bcryptjs');
const config = require('../config');
const logger = require('../utils/logger');

// ── Port Management ───────────────────────────────────────────────────────────

/**
 * Allocate the next available SSH port
 */
async function allocatePort() {
  const { portRangeStart, portRangeEnd } = config.ssh;
  
  // Find a port in range not already allocated
  const result = await db.getOne(`
    SELECT port FROM generate_series($1, $2) AS port
    WHERE port NOT IN (SELECT port FROM port_allocations)
    LIMIT 1
  `, [portRangeStart, portRangeEnd]);
  
  if (!result) throw new Error('No available SSH ports in configured range');
  return result.port;
}

/**
 * Register a port as allocated
 */
async function registerPort(port, containerId, client) {
  const q = client || db;
  await q.query(
    'INSERT INTO port_allocations (port, container_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [port, containerId]
  );
}

/**
 * Release a port allocation
 */
async function releasePort(port) {
  await db.query('DELETE FROM port_allocations WHERE port = $1', [port]);
}

// ── User Management ───────────────────────────────────────────────────────────

/**
 * Upsert a Discord user record
 */
async function upsertUser(discordId, username, tag) {
  return db.getOne(`
    INSERT INTO users (discord_id, discord_username, discord_tag, last_seen_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (discord_id) DO UPDATE SET
      discord_username = EXCLUDED.discord_username,
      discord_tag = EXCLUDED.discord_tag,
      last_seen_at = NOW()
    RETURNING *
  `, [discordId, username, tag]);
}

/**
 * Get user by Discord ID
 */
async function getUserByDiscordId(discordId) {
  return db.getOne('SELECT * FROM users WHERE discord_id = $1', [discordId]);
}

// ── Container CRUD ────────────────────────────────────────────────────────────

/**
 * Create a container record before Docker creation
 */
async function createContainerRecord(data) {
  const {
    ownerId, name, osTemplate, osImage,
    ramMb, cpuPercent, diskGb, sshPort
  } = data;
  
  return db.getOne(`
    INSERT INTO containers
      (owner_id, name, os_template, os_image, ram_mb, cpu_percent, disk_gb, ssh_port, status)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'creating')
    RETURNING *
  `, [ownerId, name, osTemplate, osImage, ramMb, cpuPercent, diskGb, sshPort]);
}

/**
 * Update container after Docker creation succeeds
 */
async function updateContainerDockerInfo(containerId, dockerId, dockerName, internalIp) {
  return db.getOne(`
    UPDATE containers SET
      docker_id = $2,
      docker_name = $3,
      internal_ip = $4,
      status = 'running'
    WHERE id = $1
    RETURNING *
  `, [containerId, dockerId, dockerName, internalIp]);
}

/**
 * Update container status
 */
async function updateContainerStatus(containerId, status) {
  return db.query(
    'UPDATE containers SET status = $2 WHERE id = $1',
    [containerId, status]
  );
}

/**
 * Soft-delete a container record
 */
async function deleteContainerRecord(containerId) {
  return db.query(
    'UPDATE containers SET status = $2, deleted_at = NOW() WHERE id = $1',
    [containerId, 'deleted']
  );
}

/**
 * Get container by ID (with owner and SSH info)
 */
async function getContainer(containerId) {
  return db.getOne('SELECT * FROM v_containers WHERE id = $1', [containerId]);
}

/**
 * Get container by name
 */
async function getContainerByName(name) {
  return db.getOne('SELECT * FROM v_containers WHERE name = $1', [name]);
}

/**
 * Get all containers owned by a user
 */
async function getUserContainers(discordId) {
  return db.getMany(`
    SELECT c.* FROM v_containers c
    JOIN users u ON c.owner_id = u.id
    WHERE u.discord_id = $1
    ORDER BY c.created_at DESC
  `, [discordId]);
}

/**
 * Get all non-deleted containers
 */
async function getAllContainers() {
  return db.getMany('SELECT * FROM v_containers ORDER BY created_at DESC');
}

/**
 * Count containers owned by a user
 */
async function countUserContainers(userId) {
  const result = await db.getOne(
    "SELECT COUNT(*) as count FROM containers WHERE owner_id = $1 AND status != 'deleted'",
    [userId]
  );
  return parseInt(result?.count || 0, 10);
}

// ── SSH Credentials ───────────────────────────────────────────────────────────

/**
 * Store SSH credentials (encrypted) for a container
 * @returns {Object} The plain credentials (before encryption is stored)
 */
async function storeSSHCredentials(containerId, username = 'root') {
  const password = generatePassword(20);
  const passwordHash = await bcrypt.hash(password, config.security.bcryptRounds);
  const passwordEnc = encrypt(password);
  
  await db.query(`
    INSERT INTO ssh_credentials (container_id, username, password_hash, password_enc)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (container_id) DO UPDATE SET
      username = EXCLUDED.username,
      password_hash = EXCLUDED.password_hash,
      password_enc = EXCLUDED.password_enc,
      updated_at = NOW()
  `, [containerId, username, passwordHash, passwordEnc]);
  
  return { username, password }; // Return plaintext for one-time display
}

/**
 * Get decrypted SSH password for display to authorized user
 */
async function getSSHPassword(containerId) {
  const cred = await db.getOne(
    'SELECT password_enc FROM ssh_credentials WHERE container_id = $1',
    [containerId]
  );
  if (!cred) return null;
  return decrypt(cred.password_enc);
}

/**
 * Reset SSH password for a container
 * @returns {string} New plaintext password
 */
async function resetSSHPassword(containerId) {
  const password = generatePassword(20);
  const passwordHash = await bcrypt.hash(password, config.security.bcryptRounds);
  const passwordEnc = encrypt(password);
  
  await db.query(`
    UPDATE ssh_credentials SET
      password_hash = $2,
      password_enc = $3,
      updated_at = NOW()
    WHERE container_id = $1
  `, [containerId, passwordHash, passwordEnc]);
  
  return password;
}

// ── Container Access Control ──────────────────────────────────────────────────

/**
 * Check if a Discord user has access to a container
 */
async function userHasAccess(discordId, containerId, minPermission = 'viewer') {
  const permOrder = { viewer: 0, user: 1, admin: 2, owner: 3 };
  const minLevel = permOrder[minPermission] ?? 0;
  
  const result = await db.getOne(`
    SELECT cu.permission FROM container_users cu
    JOIN users u ON cu.user_id = u.id
    WHERE u.discord_id = $1 AND cu.container_id = $2
    UNION
    SELECT 'owner' as permission FROM containers c
    JOIN users u ON c.owner_id = u.id
    WHERE u.discord_id = $1 AND c.id = $2
    LIMIT 1
  `, [discordId, containerId]);
  
  if (!result) return false;
  return (permOrder[result.permission] ?? -1) >= minLevel;
}

/**
 * Add a user to a container
 */
async function addContainerUser(containerId, userId, permission, addedBy) {
  return db.query(`
    INSERT INTO container_users (container_id, user_id, permission, added_by)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (container_id, user_id) DO UPDATE SET permission = EXCLUDED.permission
  `, [containerId, userId, permission, addedBy]);
}

/**
 * Remove a user from a container
 */
async function removeContainerUser(containerId, userId) {
  return db.query(
    'DELETE FROM container_users WHERE container_id = $1 AND user_id = $2',
    [containerId, userId]
  );
}

// ── Monitoring Stats ──────────────────────────────────────────────────────────

/**
 * Save a resource stats snapshot
 */
async function saveStats(containerId, stats) {
  await db.query(`
    INSERT INTO resource_stats
      (container_id, cpu_percent, ram_mb, ram_total_mb, disk_gb, disk_total_gb, net_rx_bytes, net_tx_bytes)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  `, [
    containerId,
    stats.cpuPercent,
    stats.memUsageMb,
    stats.memLimitMb,
    stats.diskUsedGb || 0,
    stats.diskTotalGb || 0,
    stats.netRxBytes,
    stats.netTxBytes,
  ]);
}

/**
 * Get latest stats for a container
 */
async function getLatestStats(containerId) {
  return db.getOne('SELECT * FROM v_latest_stats WHERE container_id = $1', [containerId]);
}

/**
 * Get stats history for graphing (last N hours)
 */
async function getStatsHistory(containerId, hours = 1) {
  return db.getMany(`
    SELECT * FROM resource_stats
    WHERE container_id = $1
      AND recorded_at > NOW() - INTERVAL '${Math.min(hours, 24)} hours'
    ORDER BY recorded_at ASC
  `, [containerId]);
}

/**
 * Purge old stats to prevent database bloat
 */
async function purgeOldStats(hoursToKeep = 24) {
  const result = await db.query(
    `DELETE FROM resource_stats WHERE recorded_at < NOW() - INTERVAL '${hoursToKeep} hours'`
  );
  return result.rowCount;
}

// ── Audit Logging ─────────────────────────────────────────────────────────────

/**
 * Write an audit log entry
 */
async function writeAuditLog(data) {
  const {
    actorDiscordId, actorUsername, action,
    targetType, targetId, targetName,
    details, guildId, channelId
  } = data;
  
  await db.query(`
    INSERT INTO audit_logs
      (actor_discord_id, actor_username, action, target_type, target_id, target_name, details, guild_id, channel_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  `, [
    actorDiscordId, actorUsername, action,
    targetType, targetId, targetName,
    details ? JSON.stringify(details) : null,
    guildId, channelId
  ]);
}

module.exports = {
  allocatePort, registerPort, releasePort,
  upsertUser, getUserByDiscordId,
  createContainerRecord, updateContainerDockerInfo, updateContainerStatus,
  deleteContainerRecord, getContainer, getContainerByName,
  getUserContainers, getAllContainers, countUserContainers,
  storeSSHCredentials, getSSHPassword, resetSSHPassword,
  userHasAccess, addContainerUser, removeContainerUser,
  saveStats, getLatestStats, getStatsHistory, purgeOldStats,
  writeAuditLog,
};
