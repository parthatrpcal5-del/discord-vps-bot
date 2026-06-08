/**
 * /vps Command — Main VPS Management Interface
 * 
 * Subcommands:
 *   create    — Launch the VPS creation wizard
 *   list      — List your VPS servers
 *   info      — Detailed info about a specific server
 *   start     — Start a server
 *   stop      — Stop a server
 *   restart   — Restart a server
 *   delete    — Delete a server permanently
 *   suspend   — Suspend (disable) a server (admin only)
 *   unsuspend — Re-enable a suspended server (admin only)
 *   ssh       — Show SSH credentials (ephemeral)
 *   ssh-reset — Reset SSH password
 *   logs      — View recent container logs
 *   stats     — Live resource statistics
 *   users     — Manage who has access to a server
 *   reinstall — Reinstall the OS (wipes data)
 */

'use strict';

const { SlashCommandBuilder } = require('discord.js');
const embeds = require('../utils/embeds');
const { requireAdmin, requireMod, isAdmin } = require('../utils/permissions');
const containerService = require('../services/containerService');
const docker = require('../services/docker');
const config = require('../config');
const { generateId } = require('../utils/encryption');
const logger = require('../utils/logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vps')
    .setDescription('VPS Management')
    // ── Subcommands ──────────────────────────────────────────────────────────
    .addSubcommand(s => s.setName('create').setDescription('Deploy a new VPS server'))
    .addSubcommand(s => s.setName('list').setDescription('List your VPS servers'))
    .addSubcommand(s => s.setName('info')
      .setDescription('Detailed info about a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('start')
      .setDescription('Start a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('stop')
      .setDescription('Stop a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('restart')
      .setDescription('Restart a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('delete')
      .setDescription('Permanently delete a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('suspend')
      .setDescription('[Admin] Suspend a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('unsuspend')
      .setDescription('[Admin] Unsuspend a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('ssh')
      .setDescription('View SSH credentials (private)')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('ssh-reset')
      .setDescription('Reset SSH password for a server')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('logs')
      .setDescription('View recent server logs')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true))
      .addIntegerOption(o => o.setName('lines').setDescription('Number of log lines (default 50)').setMinValue(10).setMaxValue(200)))
    .addSubcommand(s => s.setName('stats')
      .setDescription('View live resource statistics')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('reinstall')
      .setDescription('Reinstall server OS (WIPES ALL DATA)')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true)))
    .addSubcommand(s => s.setName('users')
      .setDescription('Manage server user access')
      .addStringOption(o => o.setName('name').setDescription('Server name').setRequired(true))
      .addStringOption(o => o.setName('action').setDescription('add/remove/list').setRequired(true)
        .addChoices(
          { name: 'Add user', value: 'add' },
          { name: 'Remove user', value: 'remove' },
          { name: 'List users', value: 'list' },
        ))
      .addUserOption(o => o.setName('user').setDescription('Target Discord user'))),

  // ── Main Execute ───────────────────────────────────────────────────────────
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    switch (sub) {
      case 'create':    return this.cmdCreate(interaction);
      case 'list':      return this.cmdList(interaction);
      case 'info':      return this.cmdInfo(interaction);
      case 'start':     return this.cmdStart(interaction);
      case 'stop':      return this.cmdStop(interaction);
      case 'restart':   return this.cmdRestart(interaction);
      case 'delete':    return this.cmdDelete(interaction);
      case 'suspend':   return this.cmdSuspend(interaction);
      case 'unsuspend': return this.cmdUnsuspend(interaction);
      case 'ssh':       return this.cmdSSH(interaction);
      case 'ssh-reset': return this.cmdSSHReset(interaction);
      case 'logs':      return this.cmdLogs(interaction);
      case 'stats':     return this.cmdStats(interaction);
      case 'reinstall': return this.cmdReinstall(interaction);
      case 'users':     return this.cmdUsers(interaction);
    }
  },

  // ── /vps create ───────────────────────────────────────────────────────────
  async cmdCreate(interaction) {
    // Check container limit
    const user = await containerService.getUserByDiscordId(interaction.user.id);
    const count = await containerService.countUserContainers(user.id);
    
    if (!isAdmin(interaction.member) && config.bot.maxContainersPerUser > 0 && count >= config.bot.maxContainersPerUser) {
      return interaction.reply({
        embeds: [embeds.error('Limit Reached', `You can only have ${config.bot.maxContainersPerUser} active servers. Delete one to create another.`)],
        ephemeral: true,
      });
    }
    
    // Start wizard: OS selection
    await interaction.reply({
      embeds: [embeds.base('🔧 VPS Creator — Step 1/4', embeds.COLORS.primary)
        .setDescription('Welcome to the **VPS Deployment Wizard**!\n\nStep 1: Select your **Operating System:**')],
      components: [embeds.osSelectMenu()],
    });
  },

  // Handles the final creation step (called from interactionCreate modal handler)
  async handleCreate(interaction, name, session) {
    const { osTemplate, ramMb, cpuPercent, diskGb } = session;
    const osInfo = config.docker.osTemplates[osTemplate];

    // Validate name uniqueness
    const existing = await containerService.getContainerByName(name);
    if (existing) {
      return interaction.editReply({
        embeds: [embeds.error('Name Taken', `A server named \`${name}\` already exists. Choose a different name.`)],
      });
    }

    // Get DB user
    const user = await containerService.getUserByDiscordId(interaction.user.id);
    
    // Allocate SSH port
    const sshPort = await containerService.allocatePort();
    
    // Create DB record first (so we have an ID)
    const record = await containerService.createContainerRecord({
      ownerId: user.id,
      name,
      osTemplate,
      osImage: osInfo.image,
      ramMb,
      cpuPercent,
      diskGb,
      sshPort,
    });

    // Show deploying status
    await interaction.editReply({
      embeds: [embeds.deploymentStatus('pulling', { name, os: osInfo.name })],
    });

    try {
      // Store SSH credentials before creation
      const { username, password } = await containerService.storeSSHCredentials(record.id);

      await interaction.editReply({ embeds: [embeds.deploymentStatus('creating', { name, os: osInfo.name })] });

      // Create and start Docker container
      const { id: dockerId, ip } = await docker.createContainer({
        name,
        image: osInfo.image,
        ramMb,
        cpuPercent,
        diskGb,
        sshPort,
        rootPassword: password,
        ownerId: user.discord_id,
      });

      // Update DB with Docker info
      await containerService.updateContainerDockerInfo(record.id, dockerId, `${config.docker.containerPrefix}-${name}`, ip);
      await containerService.registerPort(sshPort, record.id);

      await containerService.writeAuditLog({
        actorDiscordId: interaction.user.id,
        actorUsername: interaction.user.tag,
        action: 'CONTAINER_CREATE',
        targetType: 'container',
        targetId: record.id,
        targetName: name,
        details: { osTemplate, ramMb, cpuPercent, diskGb, sshPort },
      });

      logger.audit('CONTAINER_CREATE', { user: interaction.user.tag, name, osTemplate, ramMb, cpuPercent, diskGb });

      // Success — show credentials
      await interaction.editReply({
        embeds: [
          embeds.deploymentStatus('complete', { name, os: osInfo.name }),
          embeds.sshCredentials({ ...record, ssh_port: sshPort }, password),
        ],
        components: [embeds.vpsActionRow(record.id, 'running')[0]],
      });

    } catch (err) {
      logger.error('Container creation failed:', err);
      await containerService.updateContainerStatus(record.id, 'error');
      await containerService.releasePort(sshPort);
      
      await interaction.editReply({
        embeds: [embeds.deploymentStatus('failed', { name, error: err.message })],
      });
    }
  },

  // ── /vps list ─────────────────────────────────────────────────────────────
  async cmdList(interaction) {
    await interaction.deferReply();
    const containers = isAdmin(interaction.member)
      ? await containerService.getAllContainers()
      : await containerService.getUserContainers(interaction.user.id);
    
    const title = isAdmin(interaction.member) ? 'All VPS Servers' : 'Your VPS Servers';
    await interaction.editReply({ embeds: [embeds.vpsList(containers, title)] });
  },

  // ── /vps info ─────────────────────────────────────────────────────────────
  async cmdInfo(interaction) {
    await interaction.deferReply();
    const name = interaction.options.getString('name');
    const container = await containerService.getContainerByName(name);
    
    if (!container) return interaction.editReply({ embeds: [embeds.error('Not Found', `No server named \`${name}\`.`)] });
    if (!await this._checkAccess(interaction, container, 'viewer')) return;

    let stats = null;
    try {
      if (container.docker_id && container.status === 'running') {
        stats = await docker.getContainerStats(container.docker_id);
      }
    } catch (_) {}
    
    const [row1, row2] = embeds.vpsActionRow(container.id, container.status);
    await interaction.editReply({
      embeds: [embeds.vpsDetail(container, stats)],
      components: [row1, row2],
    });
  },

  // ── /vps start ────────────────────────────────────────────────────────────
  async cmdStart(interaction) {
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'user')) return;
    
    if (container.status === 'suspended') {
      return interaction.editReply({ embeds: [embeds.error('Suspended', 'This server is suspended. Contact an admin.')] });
    }
    
    await docker.startContainer(container.docker_id);
    await containerService.updateContainerStatus(container.id, 'running');
    await this._audit(interaction, 'CONTAINER_START', container);
    await interaction.editReply({ embeds: [embeds.success('Started', `**${container.name}** is now running.`)] });
  },

  // ── /vps stop ─────────────────────────────────────────────────────────────
  async cmdStop(interaction) {
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'user')) return;
    
    await docker.stopContainer(container.docker_id);
    await containerService.updateContainerStatus(container.id, 'stopped');
    await this._audit(interaction, 'CONTAINER_STOP', container);
    await interaction.editReply({ embeds: [embeds.success('Stopped', `**${container.name}** has been stopped.`)] });
  },

  // ── /vps restart ──────────────────────────────────────────────────────────
  async cmdRestart(interaction) {
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'user')) return;
    
    await docker.restartContainer(container.docker_id);
    await this._audit(interaction, 'CONTAINER_RESTART', container);
    await interaction.editReply({ embeds: [embeds.success('Restarted', `**${container.name}** has been restarted.`)] });
  },

  // ── /vps delete ───────────────────────────────────────────────────────────
  async cmdDelete(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkOwner(interaction, container)) return;

    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`vps_confirmdelete_${container.id}`).setLabel('Yes, Delete Permanently').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`vps_canceldelete_${container.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    await interaction.editReply({
      embeds: [embeds.warning('Confirm Deletion', `Permanently delete **${container.name}**? This CANNOT be undone.`)],
      components: [confirmRow],
    });
  },

  // ── /vps suspend ──────────────────────────────────────────────────────────
  async cmdSuspend(interaction) {
    if (!await requireAdmin(interaction)) return;
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    
    await docker.stopContainer(container.docker_id);
    await containerService.updateContainerStatus(container.id, 'suspended');
    await this._audit(interaction, 'CONTAINER_SUSPEND', container);
    await interaction.editReply({ embeds: [embeds.warning('Suspended', `**${container.name}** has been suspended.`)] });
  },

  // ── /vps unsuspend ────────────────────────────────────────────────────────
  async cmdUnsuspend(interaction) {
    if (!await requireAdmin(interaction)) return;
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    
    await docker.startContainer(container.docker_id);
    await containerService.updateContainerStatus(container.id, 'running');
    await this._audit(interaction, 'CONTAINER_UNSUSPEND', container);
    await interaction.editReply({ embeds: [embeds.success('Unsuspended', `**${container.name}** is now active.`)] });
  },

  // ── /vps ssh ──────────────────────────────────────────────────────────────
  async cmdSSH(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'user')) return;

    const password = await containerService.getSSHPassword(container.id);
    if (!password) {
      return interaction.editReply({ embeds: [embeds.error('No Credentials', 'SSH credentials not found. Try reinstalling.')] });
    }
    
    await this._audit(interaction, 'SSH_VIEW', container);
    await interaction.editReply({ embeds: [embeds.sshCredentials(container, password)] });
  },

  // ── /vps ssh-reset ────────────────────────────────────────────────────────
  async cmdSSHReset(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkOwner(interaction, container)) return;

    const newPassword = await containerService.resetSSHPassword(container.id);
    
    // Also update the password inside the running container
    if (container.docker_id && container.status === 'running') {
      try {
        await docker.execInContainer(container.docker_id, `echo "root:${newPassword}" | chpasswd`);
      } catch (err) {
        logger.warn('Failed to update password inside container:', err.message);
      }
    }
    
    await this._audit(interaction, 'SSH_RESET', container);
    await interaction.editReply({
      embeds: [embeds.success('Password Reset', 'SSH password has been reset.')
        .addFields({ name: '🔒 New Password', value: `\`${newPassword}\`` })],
    });
  },

  // ── /vps logs ─────────────────────────────────────────────────────────────
  async cmdLogs(interaction) {
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'viewer')) return;

    const lines = interaction.options.getInteger('lines') || 50;
    const logs = await docker.getContainerLogs(container.docker_id, lines);
    const truncated = logs.length > 1900 ? '...' + logs.slice(-1900) : logs;
    
    await interaction.editReply({
      embeds: [embeds.base(`📋 Logs — ${container.name}`, embeds.COLORS.neutral)
        .setDescription(`\`\`\`\n${truncated || 'No logs available'}\n\`\`\``)],
    });
  },

  // ── /vps stats ────────────────────────────────────────────────────────────
  async cmdStats(interaction) {
    await interaction.deferReply();
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkAccess(interaction, container, 'viewer')) return;

    let stats = {};
    try {
      if (container.docker_id && container.status === 'running') {
        stats = await docker.getContainerStats(container.docker_id);
      }
    } catch (_) {
      stats = await containerService.getLatestStats(container.id) || {};
    }
    
    await interaction.editReply({ embeds: [embeds.monitoringStats(container, stats)] });
  },

  // ── /vps reinstall ────────────────────────────────────────────────────────
  async cmdReinstall(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkOwner(interaction, container)) return;

    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`reinstall_confirm_${container.id}`).setLabel('Yes, Reinstall (WIPES DATA)').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`vps_canceldelete_${container.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    await interaction.editReply({
      embeds: [embeds.warning('Confirm Reinstall', `**ALL DATA on ${container.name} will be wiped!**\nThe OS will be reinstalled fresh. SSH credentials will be reset.`)],
      components: [confirmRow],
    });
  },

  // ── /vps users ────────────────────────────────────────────────────────────
  async cmdUsers(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const container = await this._getContainerByName(interaction, interaction.options.getString('name'));
    if (!container) return;
    if (!await this._checkOwner(interaction, container)) return;

    const action = interaction.options.getString('action');
    const targetUser = interaction.options.getUser('user');

    if (action === 'list') {
      const users = await require('../database/db').getMany(`
        SELECT cu.permission, u.discord_id, u.discord_username
        FROM container_users cu JOIN users u ON cu.user_id = u.id
        WHERE cu.container_id = $1
      `, [container.id]);
      
      const list = users.map(u => `<@${u.discord_id}> — **${u.permission}**`).join('\n') || '*No additional users*';
      return interaction.editReply({
        embeds: [embeds.info(`Users — ${container.name}`, `**Owner:** <@${container.owner_discord_id}>\n\n${list}`)],
      });
    }

    if (!targetUser) {
      return interaction.editReply({ embeds: [embeds.error('Missing User', 'Specify a user with the `user` option.')] });
    }

    if (action === 'add') {
      const dbUser = await containerService.upsertUser(targetUser.id, targetUser.username, targetUser.tag);
      await containerService.addContainerUser(container.id, dbUser.id, 'user', null);
      await this._audit(interaction, 'USER_ADDED', container, { targetUser: targetUser.tag });
      return interaction.editReply({ embeds: [embeds.success('User Added', `<@${targetUser.id}> now has access to **${container.name}**.`)] });
    }

    if (action === 'remove') {
      const dbUser = await containerService.getUserByDiscordId(targetUser.id);
      if (dbUser) await containerService.removeContainerUser(container.id, dbUser.id);
      await this._audit(interaction, 'USER_REMOVED', container, { targetUser: targetUser.tag });
      return interaction.editReply({ embeds: [embeds.success('User Removed', `<@${targetUser.id}> no longer has access to **${container.name}**.`)] });
    }
  },

  // ── Private Helpers ────────────────────────────────────────────────────────
  async _getContainerByName(interaction, name) {
    const container = await containerService.getContainerByName(name);
    if (!container) {
      await interaction.editReply({ embeds: [embeds.error('Not Found', `No server named \`${name}\`.`)] });
      return null;
    }
    return container;
  },

  async _checkAccess(interaction, container, minPerm) {
    const isOwner = container.owner_discord_id === interaction.user.id;
    if (isOwner || isAdmin(interaction.member)) return true;
    const hasAccess = await containerService.userHasAccess(interaction.user.id, container.id, minPerm);
    if (!hasAccess) {
      await interaction.editReply({ embeds: [embeds.error('Access Denied', 'You do not have access to this server.')] });
      return false;
    }
    return true;
  },

  async _checkOwner(interaction, container) {
    const isOwner = container.owner_discord_id === interaction.user.id;
    if (isOwner || isAdmin(interaction.member)) return true;
    await interaction.editReply({ embeds: [embeds.error('Access Denied', 'Only the server owner can perform this action.')] });
    return false;
  },

  async _audit(interaction, action, container, extra = {}) {
    await containerService.writeAuditLog({
      actorDiscordId: interaction.user.id,
      actorUsername: interaction.user.tag,
      action,
      targetType: 'container',
      targetId: container.id,
      targetName: container.name,
      details: extra,
      guildId: interaction.guildId,
      channelId: interaction.channelId,
    });
    logger.audit(action, { user: interaction.user.tag, container: container.name, ...extra });
  },
};
