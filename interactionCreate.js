/**
 * Interaction Create Event Handler
 * Routes slash commands, buttons, select menus, and modals to their handlers
 */

'use strict';

const logger = require('../utils/logger');
const embeds = require('../utils/embeds');
const { requireUser } = require('../utils/permissions');
const containerService = require('../services/containerService');
const docker = require('../services/docker');

module.exports = {
  name: 'interactionCreate',
  async execute(interaction, client) {
    try {
      // ── Slash Commands ───────────────────────────────────────────────────
      if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);
        if (!command) return;

        // Upsert user into DB on every command use
        await containerService.upsertUser(
          interaction.user.id,
          interaction.user.username,
          interaction.user.tag
        );

        // Require at least user role for all commands
        if (!await requireUser(interaction)) return;

        logger.info(`Command: /${interaction.commandName} by ${interaction.user.tag}`);
        await command.execute(interaction, client);
      }

      // ── Button Interactions ──────────────────────────────────────────────
      else if (interaction.isButton()) {
        await handleButton(interaction);
      }

      // ── Select Menu Interactions ─────────────────────────────────────────
      else if (interaction.isStringSelectMenu()) {
        await handleSelectMenu(interaction, client);
      }

      // ── Modal Submissions ────────────────────────────────────────────────
      else if (interaction.isModalSubmit()) {
        await handleModal(interaction, client);
      }

    } catch (err) {
      logger.error('Interaction handler error:', err);
      const errEmbed = embeds.error('Something went wrong', err.message || 'An unexpected error occurred.');
      
      try {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ embeds: [errEmbed], ephemeral: true });
        } else {
          await interaction.reply({ embeds: [errEmbed], ephemeral: true });
        }
      } catch (_) { /* interaction may have expired */ }
    }
  },
};

// ── Button Handler ─────────────────────────────────────────────────────────────
async function handleButton(interaction) {
  const [action, sub, containerId] = interaction.customId.split('_');
  // customId format: vps_<action>_<containerId>
  
  if (action !== 'vps') return;

  // Defer to prevent timeout on long operations
  await interaction.deferReply({ ephemeral: ['ssh', 'delete'].includes(sub) });

  const container = await containerService.getContainer(containerId);
  if (!container) {
    return interaction.editReply({ embeds: [embeds.error('Not Found', 'Container not found.')] });
  }

  // Verify access
  const hasAccess = await containerService.userHasAccess(interaction.user.id, containerId, 'user');
  const isOwner = container.owner_discord_id === interaction.user.id;
  
  switch (sub) {
    case 'start': {
      if (!container.docker_id) return interaction.editReply({ embeds: [embeds.error('Error', 'Container has no Docker ID.')] });
      await docker.startContainer(container.docker_id);
      await containerService.updateContainerStatus(containerId, 'running');
      await containerService.writeAuditLog({ actorDiscordId: interaction.user.id, actorUsername: interaction.user.tag, action: 'CONTAINER_START', targetType: 'container', targetId: containerId, targetName: container.name });
      return interaction.editReply({ embeds: [embeds.success('Started', `**${container.name}** is now running.`)] });
    }
    
    case 'stop': {
      await docker.stopContainer(container.docker_id);
      await containerService.updateContainerStatus(containerId, 'stopped');
      await containerService.writeAuditLog({ actorDiscordId: interaction.user.id, actorUsername: interaction.user.tag, action: 'CONTAINER_STOP', targetType: 'container', targetId: containerId, targetName: container.name });
      return interaction.editReply({ embeds: [embeds.success('Stopped', `**${container.name}** has been stopped.`)] });
    }
    
    case 'restart': {
      await docker.restartContainer(container.docker_id);
      await containerService.writeAuditLog({ actorDiscordId: interaction.user.id, actorUsername: interaction.user.tag, action: 'CONTAINER_RESTART', targetType: 'container', targetId: containerId, targetName: container.name });
      return interaction.editReply({ embeds: [embeds.success('Restarted', `**${container.name}** has been restarted.`)] });
    }
    
    case 'stats': {
      let stats = null;
      try { stats = await docker.getContainerStats(container.docker_id); } catch (_) {}
      const statsLatest = await containerService.getLatestStats(containerId);
      return interaction.editReply({ embeds: [embeds.monitoringStats(container, stats || statsLatest || {})] });
    }
    
    case 'ssh': {
      if (!isOwner && !await containerService.userHasAccess(interaction.user.id, containerId, 'admin')) {
        return interaction.editReply({ embeds: [embeds.error('Access Denied', 'Only the owner can view SSH credentials.')] });
      }
      const password = await containerService.getSSHPassword(containerId);
      if (!password) return interaction.editReply({ embeds: [embeds.error('No Credentials', 'SSH credentials not found.')] });
      return interaction.editReply({ embeds: [embeds.sshCredentials(container, password)] });
    }
    
    case 'logs': {
      const logs = await docker.getContainerLogs(container.docker_id, 30);
      const truncated = logs.length > 1800 ? '...' + logs.slice(-1800) : logs;
      return interaction.editReply({
        embeds: [embeds.base(`📋 Logs — ${container.name}`, embeds.COLORS.neutral)
          .setDescription(`\`\`\`\n${truncated || 'No logs available'}\n\`\`\``)],
      });
    }
    
    case 'delete': {
      if (!isOwner) {
        return interaction.editReply({ embeds: [embeds.error('Access Denied', 'Only the owner can delete this server.')] });
      }
      // Two-step: require confirm button
      const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
      const confirmRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`vps_confirmdelete_${containerId}`).setLabel('Yes, Delete Permanently').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`vps_canceldelete_${containerId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      return interaction.editReply({
        embeds: [embeds.warning('Confirm Deletion', `Are you sure you want to **permanently delete** \`${container.name}\`?\n\nThis cannot be undone.`)],
        components: [confirmRow],
      });
    }
    
    case 'confirmdelete': {
      if (container.docker_id) await docker.removeContainer(container.docker_id);
      if (container.ssh_port) await containerService.releasePort(container.ssh_port);
      await containerService.deleteContainerRecord(containerId);
      await containerService.writeAuditLog({ actorDiscordId: interaction.user.id, actorUsername: interaction.user.tag, action: 'CONTAINER_DELETE', targetType: 'container', targetId: containerId, targetName: container.name });
      return interaction.editReply({ embeds: [embeds.success('Deleted', `**${container.name}** has been permanently deleted.`)], components: [] });
    }
    
    case 'canceldelete': {
      return interaction.editReply({ embeds: [embeds.info('Cancelled', 'Deletion cancelled.')], components: [] });
    }
  }
}

// ── Select Menu Handler ────────────────────────────────────────────────────────
async function handleSelectMenu(interaction, client) {
  const { customId, values } = interaction;

  // VPS creation wizard — uses session stored in client.vpsWizard
  if (!client.vpsWizard) client.vpsWizard = new Map();
  const sessionKey = `${interaction.user.id}`;
  let session = client.vpsWizard.get(sessionKey) || {};

  if (customId === 'vps_os_select') {
    session.osTemplate = values[0];
    client.vpsWizard.set(sessionKey, session);
    await interaction.update({
      embeds: [embeds.base('🔧 VPS Creator — Step 2/4', embeds.COLORS.primary).setDescription('Select **RAM** allocation for your VPS:')],
      components: [embeds.ramSelectMenu()],
    });
  }
  else if (customId === 'vps_ram_select') {
    session.ramMb = parseInt(values[0], 10);
    client.vpsWizard.set(sessionKey, session);
    await interaction.update({
      embeds: [embeds.base('🔧 VPS Creator — Step 3/4', embeds.COLORS.primary).setDescription('Select **CPU** limit for your VPS:')],
      components: [embeds.cpuSelectMenu()],
    });
  }
  else if (customId === 'vps_cpu_select') {
    session.cpuPercent = parseInt(values[0], 10);
    client.vpsWizard.set(sessionKey, session);
    await interaction.update({
      embeds: [embeds.base('🔧 VPS Creator — Step 4/4', embeds.COLORS.primary).setDescription('Select **Disk** size for your VPS:')],
      components: [embeds.diskSelectMenu()],
    });
  }
  else if (customId === 'vps_disk_select') {
    session.diskGb = parseInt(values[0], 10);
    client.vpsWizard.set(sessionKey, session);
    
    // Show modal for server name
    const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
    const modal = new ModalBuilder()
      .setCustomId('vps_create_modal')
      .setTitle('Name Your VPS')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('vps_name')
            .setLabel('Server Name (letters, numbers, hyphens only)')
            .setStyle(TextInputStyle.Short)
            .setMinLength(3)
            .setMaxLength(30)
            .setPlaceholder('my-server-01')
            .setRequired(true)
        )
      );
    await interaction.showModal(modal);
  }
}

// ── Modal Handler ──────────────────────────────────────────────────────────────
async function handleModal(interaction, client) {
  if (interaction.customId === 'vps_create_modal') {
    await interaction.deferReply({ ephemeral: false });
    
    const rawName = interaction.fields.getTextInputValue('vps_name');
    // Sanitize: only allow alphanumeric and hyphens
    const name = rawName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 30);
    
    const sessionKey = `${interaction.user.id}`;
    const session = client.vpsWizard?.get(sessionKey);
    
    if (!session?.osTemplate || !session?.ramMb || !session?.cpuPercent || !session?.diskGb) {
      return interaction.editReply({ embeds: [embeds.error('Session Expired', 'Please start over with `/vps create`.')] });
    }
    
    // Delegate to create command logic
    const createCommand = client.commands.get('vps');
    if (createCommand?.handleCreate) {
      await createCommand.handleCreate(interaction, name, session);
      client.vpsWizard.delete(sessionKey);
    }
  }
}
