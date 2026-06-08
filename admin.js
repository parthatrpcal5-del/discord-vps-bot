/**
 * /admin Command — Administrative Tools
 * Requires Admin role for all subcommands
 */

'use strict';

const { SlashCommandBuilder } = require('discord.js');
const embeds = require('../utils/embeds');
const { requireAdmin } = require('../utils/permissions');
const containerService = require('../services/containerService');
const db = require('../database/db');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin')
    .setDescription('[Admin] Administrative management')
    .setDefaultMemberPermissions(0) // Hidden from non-admins in UI
    .addSubcommand(s => s.setName('list-all').setDescription('List all VPS servers on the host'))
    .addSubcommand(s => s.setName('audit')
      .setDescription('View audit log')
      .addIntegerOption(o => o.setName('limit').setDescription('Entries to show (default 20)').setMinValue(1).setMaxValue(50)))
    .addSubcommand(s => s.setName('stats').setDescription('Overall system statistics'))
    .addSubcommand(s => s.setName('purge-stats').setDescription('Purge old monitoring data')),

  async execute(interaction) {
    if (!await requireAdmin(interaction)) return;
    
    const sub = interaction.options.getSubcommand();
    await interaction.deferReply({ ephemeral: true });

    switch (sub) {
      case 'list-all': {
        const containers = await containerService.getAllContainers();
        await interaction.editReply({ embeds: [embeds.vpsList(containers, `All Servers (${containers.length})`)] });
        break;
      }

      case 'audit': {
        const limit = interaction.options.getInteger('limit') || 20;
        const logs = await db.getMany(
          'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1', [limit]
        );
        
        const embed = embeds.base(`📜 Audit Log — Last ${limit} Actions`, embeds.COLORS.neutral);
        const lines = logs.map(l =>
          `\`${new Date(l.created_at).toLocaleTimeString()}\` **${l.action}** by \`${l.actor_username || 'unknown'}\`` +
          (l.target_name ? ` on \`${l.target_name}\`` : '')
        );
        embed.setDescription(lines.join('\n') || '*No audit entries found.*');
        await interaction.editReply({ embeds: [embed] });
        break;
      }

      case 'stats': {
        const [containerStats] = await db.getMany(`
          SELECT
            COUNT(*) FILTER (WHERE status = 'running') as running,
            COUNT(*) FILTER (WHERE status = 'stopped') as stopped,
            COUNT(*) FILTER (WHERE status = 'suspended') as suspended,
            COUNT(*) FILTER (WHERE deleted_at IS NULL) as total,
            SUM(ram_mb) FILTER (WHERE deleted_at IS NULL) as total_ram_mb,
            SUM(disk_gb) FILTER (WHERE deleted_at IS NULL) as total_disk_gb,
            COUNT(DISTINCT owner_id) FILTER (WHERE deleted_at IS NULL) as unique_owners
          FROM containers
        `);
        const userCount = await db.getOne('SELECT COUNT(*) as count FROM users');

        const embed = embeds.base('📊 System Overview', embeds.COLORS.primary)
          .addFields(
            { name: '🟢 Running', value: containerStats.running || '0', inline: true },
            { name: '🔴 Stopped', value: containerStats.stopped || '0', inline: true },
            { name: '🟡 Suspended', value: containerStats.suspended || '0', inline: true },
            { name: '📦 Total VPS', value: containerStats.total || '0', inline: true },
            { name: '👥 Total Users', value: userCount?.count || '0', inline: true },
            { name: '👤 VPS Owners', value: containerStats.unique_owners || '0', inline: true },
            { name: '💾 Total RAM Allocated', value: `${containerStats.total_ram_mb || 0} MB`, inline: true },
            { name: '💽 Total Disk Allocated', value: `${containerStats.total_disk_gb || 0} GB`, inline: true },
          );
        await interaction.editReply({ embeds: [embed] });
        break;
      }

      case 'purge-stats': {
        const deleted = await containerService.purgeOldStats(24);
        await interaction.editReply({
          embeds: [embeds.success('Stats Purged', `Removed ${deleted} monitoring records older than 24 hours.`)],
        });
        break;
      }
    }
  },
};
