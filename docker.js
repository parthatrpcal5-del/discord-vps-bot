/**
 * Docker Service
 * 
 * Wraps dockerode to provide high-level container management.
 * All resource limits are enforced at the Docker API level —
 * containers physically cannot exceed their allocations.
 */

'use strict';

const Docker = require('dockerode');
const config = require('../config');
const logger = require('../utils/logger');

// Initialize Docker client
const docker = new Docker(
  config.docker.host
    ? { host: config.docker.host }
    : { socketPath: config.docker.socketPath }
);

/**
 * Verify Docker daemon is reachable
 */
async function verify() {
  const info = await docker.info();
  logger.info(`Docker connected: ${info.Name}, containers: ${info.Containers}`);
  return info;
}

/**
 * Ensure the isolation network exists
 */
async function ensureNetwork(networkName) {
  const networks = await docker.listNetworks({ filters: { name: [networkName] } });
  if (networks.length === 0) {
    await docker.createNetwork({
      Name: networkName,
      Driver: 'bridge',
      Internal: false, // Allow internet access; set true to isolate
      Options: { 'com.docker.network.bridge.enable_icc': 'false' }, // No container-to-container comms
    });
    logger.info(`Created Docker network: ${networkName}`);
  }
}

/**
 * Pull a Docker image if not already present
 */
async function pullImage(imageName) {
  return new Promise((resolve, reject) => {
    docker.pull(imageName, (err, stream) => {
      if (err) return reject(err);
      docker.modem.followProgress(stream, (err, output) => {
        if (err) return reject(err);
        resolve(output);
      });
    });
  });
}

/**
 * Create and start a VPS container with strict resource limits
 * 
 * @param {Object} opts
 * @param {string} opts.name        - Container name
 * @param {string} opts.image       - Docker image (e.g., "ubuntu:22.04")
 * @param {number} opts.ramMb       - RAM limit in MB
 * @param {number} opts.cpuPercent  - CPU limit (100 = 1 core)
 * @param {number} opts.diskGb      - Disk size in GB (requires storage driver support)
 * @param {number} opts.sshPort     - Host port to map to container port 22
 * @param {string} opts.rootPassword - Root password to set inside container
 * @returns {Promise<{id: string, ip: string}>}
 */
async function createContainer(opts) {
  const { name, image, ramMb, cpuPercent, diskGb, sshPort, rootPassword } = opts;

  // Pull image first (no-op if already present)
  logger.info(`Pulling image: ${image}`);
  await pullImage(image);

  // Convert resource allocations to Docker API units
  const ramBytes = ramMb * 1024 * 1024;
  // Docker CPU quota: cpuPeriod=100000µs, cpuQuota = (cpuPercent/100)*cpuPeriod
  const cpuPeriod = 100000;
  const cpuQuota = Math.floor((cpuPercent / 100) * cpuPeriod);
  const diskBytes = diskGb * 1024 * 1024 * 1024;

  // Startup script: install openssh-server, set root password, configure SSH
  const startupScript = [
    '#!/bin/bash',
    'set -e',
    'export DEBIAN_FRONTEND=noninteractive',
    'apt-get update -qq',
    'apt-get install -y -qq openssh-server sudo curl wget vim nano htop',
    // Configure SSH: allow root login, password auth
    'mkdir -p /var/run/sshd',
    'sed -i "s/#PermitRootLogin.*/PermitRootLogin yes/" /etc/ssh/sshd_config',
    'sed -i "s/#PasswordAuthentication.*/PasswordAuthentication yes/" /etc/ssh/sshd_config',
    'sed -i "s/PasswordAuthentication no/PasswordAuthentication yes/" /etc/ssh/sshd_config',
    // Set root password
    `echo "root:${rootPassword}" | chpasswd`,
    // Security hardening
    'sed -i "s/#MaxAuthTries.*/MaxAuthTries 5/" /etc/ssh/sshd_config',
    'echo "AllowTcpForwarding no" >> /etc/ssh/sshd_config',
    'echo "X11Forwarding no" >> /etc/ssh/sshd_config',
    // Start SSH daemon in foreground
    '/usr/sbin/sshd -D',
  ].join('\n');

  const container = await docker.createContainer({
    name: `${config.docker.containerPrefix}-${name}`,
    Image: image,
    Hostname: name,
    Cmd: ['/bin/bash', '-c', startupScript],
    
    // Resource limits enforced at kernel level via cgroups
    HostConfig: {
      // Memory: hard limit — OOM killer will terminate if exceeded
      Memory: ramBytes,
      MemorySwap: ramBytes,         // Disable swap (memory = swap means no swap)
      MemoryReservation: Math.floor(ramBytes * 0.8), // Soft reservation at 80%
      
      // CPU: enforced via CFS bandwidth throttling
      CpuPeriod: cpuPeriod,
      CpuQuota: cpuQuota,
      CpuShares: Math.floor(cpuPercent * 10), // Relative weight
      
      // Disk I/O limits (blkio)
      BlkioWeight: 500,
      
      // Storage size limit (requires overlay2 with xfs or devicemapper)
      StorageOpt: { size: `${diskGb}G` },
      
      // Network: connect to isolation network
      NetworkMode: config.docker.network,
      
      // Port mapping: host sshPort -> container 22
      PortBindings: {
        '22/tcp': [{ HostIp: '0.0.0.0', HostPort: sshPort.toString() }],
      },
      
      // Security: drop all capabilities, add only what SSH needs
      CapDrop: ['ALL'],
      CapAdd: ['SETUID', 'SETGID', 'CHOWN', 'DAC_OVERRIDE', 'NET_BIND_SERVICE'],
      
      // Prevent privilege escalation
      SecurityOpt: ['no-new-privileges:true'],
      
      // Restart policy
      RestartPolicy: { Name: 'unless-stopped' },
      
      // Resource pids limit to prevent fork bombs
      PidsLimit: 200,
    },
    
    ExposedPorts: { '22/tcp': {} },
    
    // Labels for identification
    Labels: {
      'vps-bot': 'true',
      'vps-bot.name': name,
      'vps-bot.owner': opts.ownerId || 'unknown',
    },
  });

  await container.start();
  logger.info(`Container started: ${name}`);

  // Get container's internal IP
  const info = await container.inspect();
  const ip = info.NetworkSettings.Networks[config.docker.network]?.IPAddress || 'unknown';

  return { id: container.id, ip };
}

/**
 * Start a stopped container
 */
async function startContainer(dockerId) {
  const container = docker.getContainer(dockerId);
  await container.start();
}

/**
 * Stop a running container
 */
async function stopContainer(dockerId, timeout = 10) {
  const container = docker.getContainer(dockerId);
  await container.stop({ t: timeout });
}

/**
 * Restart a container
 */
async function restartContainer(dockerId, timeout = 10) {
  const container = docker.getContainer(dockerId);
  await container.restart({ t: timeout });
}

/**
 * Remove a container permanently
 */
async function removeContainer(dockerId) {
  const container = docker.getContainer(dockerId);
  try { await container.stop({ t: 5 }); } catch (_) { /* already stopped */ }
  await container.remove({ force: true, v: true }); // v=true removes anonymous volumes
}

/**
 * Get container stats snapshot (CPU, memory, network)
 */
async function getContainerStats(dockerId) {
  const container = docker.getContainer(dockerId);
  const stats = await container.stats({ stream: false });
  
  // Calculate CPU percentage
  const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
  const systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;
  const numCpus = stats.cpu_stats.online_cpus || 1;
  const cpuPercent = systemDelta > 0 ? (cpuDelta / systemDelta) * numCpus * 100 : 0;
  
  // Memory
  const memUsage = stats.memory_stats.usage - (stats.memory_stats.stats?.cache || 0);
  const memLimit = stats.memory_stats.limit;
  
  // Network
  let rxBytes = 0, txBytes = 0;
  if (stats.networks) {
    for (const iface of Object.values(stats.networks)) {
      rxBytes += iface.rx_bytes || 0;
      txBytes += iface.tx_bytes || 0;
    }
  }
  
  return {
    cpuPercent: parseFloat(cpuPercent.toFixed(2)),
    memUsageMb: Math.round(memUsage / 1024 / 1024),
    memLimitMb: Math.round(memLimit / 1024 / 1024),
    memPercent: memLimit > 0 ? parseFloat(((memUsage / memLimit) * 100).toFixed(2)) : 0,
    netRxBytes: rxBytes,
    netTxBytes: txBytes,
  };
}

/**
 * Inspect a container for status and info
 */
async function inspectContainer(dockerId) {
  const container = docker.getContainer(dockerId);
  return container.inspect();
}

/**
 * Get recent logs from a container
 */
async function getContainerLogs(dockerId, lines = 50) {
  const container = docker.getContainer(dockerId);
  const logs = await container.logs({
    stdout: true,
    stderr: true,
    tail: lines,
    timestamps: true,
  });
  // logs is a Buffer with Docker multiplexing headers; strip them
  return logs.toString('utf8').replace(/[\x00-\x08\x0e-\x1f]/g, '').trim();
}

/**
 * List all VPS-bot-managed containers
 */
async function listManagedContainers() {
  return docker.listContainers({
    all: true,
    filters: { label: ['vps-bot=true'] },
  });
}

/**
 * Execute a command inside a running container
 * Used for reinstall operations
 */
async function execInContainer(dockerId, command) {
  const container = docker.getContainer(dockerId);
  const exec = await container.exec({
    Cmd: ['/bin/bash', '-c', command],
    AttachStdout: true,
    AttachStderr: true,
  });
  const stream = await exec.start();
  return new Promise((resolve, reject) => {
    let output = '';
    stream.on('data', chunk => { output += chunk.toString(); });
    stream.on('end', () => resolve(output));
    stream.on('error', reject);
  });
}

module.exports = {
  verify,
  ensureNetwork,
  pullImage,
  createContainer,
  startContainer,
  stopContainer,
  restartContainer,
  removeContainer,
  getContainerStats,
  inspectContainer,
  getContainerLogs,
  listManagedContainers,
  execInContainer,
};
