/**
 * Embed Builders
 * Centralized, consistent Discord embed templates for all bot responses
 */

'use strict';

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const config = require('../config');

const COLORS = {
  primary:  0x5865F2,  // Discord blurple
  success:  0x57F287,  // Green
  warning:  0xFEE75C,  // Yellow
  error:    0xED4245,  // Red
  info:     0x00B0F4,  // Blue
  neutral:  0x2F3136,  // Dark
};

// ── Status Colors ─────────────────────────────────────────────────────────────
function statusColor(status) {
  const map = {
    running: COLORS.success,
    stopped: COLORS.error,
    suspended: COLORS.warning,
    creating: COLORS.info,
    reinstalling: COLORS.warning,
    error: COLORS.error,
  };
  return map[status] || COLORS.neutral;
}

function statusEmoji(status) {
  const map = {
    running: '🟢',
    stopped: '🔴',
    suspended: '🟡',
    creating: '🔵',
    reinstalling: '🟠',
    error: '❌',
    deleted: '🗑️',
  };
  return map[status] || '⚪';
}

// ── Base Embed ────────────────────────────────────────────────────────────────
function base(title, color = COLORS.primary) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setTimestamp()
    .setFooter({ text: 'VPS Manager Bot' });
}

// ── Success / Error helpers ───────────────────────────────────────────────────
function success(title, description) {
  return base(`✅ ${title}`, COLORS.success).setDescription(description);
}

function error(title, description) {
  return base(`❌ ${title}`, COLORS.error).setDescription(description);
}

function warning(title, description) {
  return base(`⚠️ ${title}`, COLORS.warning).setDescription(description);
}

function info(title, description) {
  return base(`ℹ️ ${title}`, COLORS.info).setDescription(description);
}

// ── VPS List Embed ────────────────────────────────────────────────────────────
function vpsList(containers, title = 'Your VPS Servers') {
  const embed = base(title, COLORS.primary)
    .setDescription(containers.length === 0 
      ? '*No servers found. Use `/vps create` to deploy one.*'
      : null);
  
  for (const c of containers.slice(0, 10)) {
    const osInfo = config.docker.osTemplates[c.os_template];
    const osEmoji = osInfo?.emoji || '🖥️';
    embed.addFields({
      name: `${statusEmoji(c.status)} ${osEmoji} ${c.name}`,
      value: [
        `**Status:** ${c.status.toUpperCase()}`,
        `**OS:** ${osInfo?.name || c.os_template}`,
        `**Resources:** ${c.ram_mb}MB RAM • ${c.cpu_percent}% CPU • ${c.disk_gb}GB Disk`,
        `**SSH:** \`${config.ssh.host}:${c.ssh_port}\``,
        `**ID:** \`${c.id.slice(0, 8)}\``,
      ].join('\n'),
      inline: true,
    });
  }
  
  return embed;
}

// ── VPS Detail Embed ──────────────────────────────────────────────────────────
function vpsDetail(container, stats = null) {
  const osInfo = config.docker.osTemplates[container.os_template];
  
  const embed = base(`${statusEmoji(container.status)} ${container.name}`, statusColor(container.status))
    .addFields(
      { name: '📋 Status', value: container.status.toUpperCase(), inline: true },
      { name: '🖥️ OS', value: osInfo?.name || container.os_template, inline: true },
      { name: '🔑 Owner', value: `<@${container.owner_discord_id}>`, inline: true },
      { name: '💾 RAM', value: `${container.ram_mb} MB`, inline: true },
      { name: '⚡ CPU', value: `${container.cpu_percent}%`, inline: true },
      { name: '💽 Disk', value: `${container.disk_gb} GB`, inline: true },
      { name: '🌐 SSH Host', value: `\`${config.ssh.host}\``, inline: true },
      { name: '🔌 SSH Port', value: `\`${container.ssh_port}\``, inline: true },
      { name: '👤 SSH User', value: `\`${container.ssh_username || 'root'}\``, inline: true },
      { name: '📅 Created', value: `<t:${Math.floor(new Date(container.created_at).getTime() / 1000)}:R>`, inline: true },
    );
  
  if (stats) {
    const cpuBar = resourceBar(stats.cpu_percent, 100);
    const ramBar = resourceBar(stats.ram_mb, stats.ram_total_mb);
    embed.addFields({
      name: '📊 Live Resource Usage',
      value: [
        `**CPU:** ${cpuBar} ${stats.cpu_percent.toFixed(1)}%`,
        `**RAM:** ${ramBar} ${stats.ram_mb}/${stats.ram_total_mb} MB`,
        `**Net:** ↓ ${formatBytes(stats.net_rx_bytes)} • ↑ ${formatBytes(stats.net_tx_bytes)}`,
      ].join('\n'),
      inline: false,
    });
  }
  
  embed.setFooter({ text: `Container ID: ${container.id}` });
  return embed;
}

// ── SSH Credentials Embed (ephemeral only) ────────────────────────────────────
function sshCredentials(container, password) {
  return new EmbedBuilder()
    .setColor(COLORS.warning)
    .setTitle('🔑 SSH Connection Details')
    .setDescription('⚠️ **This message is only visible to you. Do not share these credentials.**')
    .addFields(
      { name: '🌐 Host', value: `\`${config.ssh.host}\``, inline: true },
      { name: '🔌 Port', value: `\`${container.ssh_port}\``, inline: true },
      { name: '👤 Username', value: `\`root\``, inline: true },
      { name: '🔒 Password', value: `\`${password}\``, inline: false },
      { name: '💻 SSH Command', value: `\`\`\`ssh root@${config.ssh.host} -p ${container.ssh_port}\`\`\`` },
    )
    .setTimestamp()
    .setFooter({ text: 'These credentials are encrypted at rest. Reset with /vps ssh-reset' });
}

// ── Monitoring Embed ──────────────────────────────────────────────────────────
function monitoringStats(container, stats) {
  const cpuBar = resourceBar(stats.cpu_percent, 100);
  const ramBar = resourceBar(stats.ram_mb, stats.ram_total_mb);
  const diskBar = stats.disk_gb ? resourceBar(stats.disk_gb, stats.disk_total_gb) : '⬜⬜⬜⬜⬜';
  
  return base(`📊 ${container.name} — Live Stats`, statusColor(container.status))
    .addFields(
      { name: `⚡ CPU — ${stats.cpu_percent.toFixed(1)}%`, value: cpuBar, inline: false },
      { name: `💾 RAM — ${stats.ram_mb}/${stats.ram_total_mb} MB`, value: ramBar, inline: false },
      { name: `💽 Disk — ${(stats.disk_gb || 0).toFixed(1)}/${stats.disk_total_gb || container.disk_gb} GB`, value: diskBar, inline: false },
      { name: '🌐 Network', value: `↓ ${formatBytes(stats.net_rx_bytes)} received  •  ↑ ${formatBytes(stats.net_tx_bytes)} sent`, inline: false },
      { name: '🟢 Status', value: container.status.toUpperCase(), inline: true },
      { name: '📅 Recorded', value: `<t:${Math.floor(new Date(stats.recorded_at || Date.now()).getTime() / 1000)}:R>`, inline: true },
    );
}

// ── Deployment Status Embed ───────────────────────────────────────────────────
function deploymentStatus(stage, details = {}) {
  const stages = {
    pulling:    { color: COLORS.info,    emoji: '⬇️',  title: 'Pulling OS Image...' },
    creating:   { color: COLORS.info,    emoji: '🔧',  title: 'Creating Container...' },
    configuring:{ color: COLORS.info,    emoji: '⚙️',  title: 'Configuring SSH...' },
    complete:   { color: COLORS.success, emoji: '✅',  title: 'Deployment Complete!' },
    failed:     { color: COLORS.error,   emoji: '❌',  title: 'Deployment Failed' },
  };
  
  const s = stages[stage] || stages.creating;
  const embed = base(`${s.emoji} ${s.title}`, s.color);
  
  if (details.name) embed.addFields({ name: 'Server Name', value: details.name, inline: true });
  if (details.os) embed.addFields({ name: 'OS', value: details.os, inline: true });
  if (details.error) embed.addFields({ name: 'Error', value: `\`\`\`${details.error}\`\`\`` });
  
  return embed;
}

// ── Action Row Builders ───────────────────────────────────────────────────────
function vpsActionRow(containerId, status) {
  const isRunning = status === 'running';
  const isSuspended = status === 'suspended';
  
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vps_start_${containerId}`)
      .setLabel('Start')
      .setStyle(ButtonStyle.Success)
      .setEmoji('▶️')
      .setDisabled(isRunning),
    new ButtonBuilder()
      .setCustomId(`vps_stop_${containerId}`)
      .setLabel('Stop')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('⏹️')
      .setDisabled(!isRunning),
    new ButtonBuilder()
      .setCustomId(`vps_restart_${containerId}`)
      .setLabel('Restart')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🔄')
      .setDisabled(!isRunning),
    new ButtonBuilder()
      .setCustomId(`vps_stats_${containerId}`)
      .setLabel('Stats')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('📊'),
  );
  
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vps_ssh_${containerId}`)
      .setLabel('SSH Info')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🔑'),
    new ButtonBuilder()
      .setCustomId(`vps_logs_${containerId}`)
      .setLabel('Logs')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('📋'),
    new ButtonBuilder()
      .setCustomId(`vps_delete_${containerId}`)
      .setLabel('Delete')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🗑️'),
  );
  
  return [row, row2];
}

function osSelectMenu() {
  const options = Object.entries(config.docker.osTemplates).map(([key, val]) => ({
    label: val.name,
    description: val.description,
    value: key,
    emoji: val.emoji,
  }));
  
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('vps_os_select')
      .setPlaceholder('Select Operating System')
      .addOptions(options)
  );
}

function ramSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('vps_ram_select')
      .setPlaceholder('Select RAM Amount')
      .addOptions(config.resources.ramOptions.map(mb => ({
        label: mb >= 1024 ? `${mb/1024} GB RAM` : `${mb} MB RAM`,
        value: mb.toString(),
      })))
  );
}

function cpuSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('vps_cpu_select')
      .setPlaceholder('Select CPU Limit')
      .addOptions(config.resources.cpuOptions.map(pct => ({
        label: pct >= 100 ? `${pct/100} Core(s) (${pct}%)` : `${pct}% of 1 Core`,
        value: pct.toString(),
      })))
  );
}

function diskSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('vps_disk_select')
      .setPlaceholder('Select Disk Size')
      .addOptions(config.resources.diskOptions.map(gb => ({
        label: `${gb} GB Storage`,
        value: gb.toString(),
      })))
  );
}

// ── Utility Functions ─────────────────────────────────────────────────────────
function resourceBar(used, total, length = 10) {
  if (!total || total === 0) return '⬜'.repeat(length);
  const pct = Math.min(used / total, 1);
  const filled = Math.round(pct * length);
  const color = pct > 0.9 ? '🟥' : pct > 0.7 ? '🟨' : '🟩';
  return color.repeat(filled) + '⬜'.repeat(length - filled);
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
}

module.exports = {
  COLORS, success, error, warning, info, base,
  vpsList, vpsDetail, sshCredentials, monitoringStats, deploymentStatus,
  vpsActionRow, osSelectMenu, ramSelectMenu, cpuSelectMenu, diskSelectMenu,
  resourceBar, formatBytes, statusEmoji, statusColor,
};
