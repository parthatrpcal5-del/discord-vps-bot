'use strict';

const { SlashCommandBuilder } = require('discord.js');
const embeds = require('../utils/embeds');
const { isAdmin, isMod } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show all available VPS bot commands'),

  async execute(interaction) {
    const admin = isAdmin(interaction.member);
    const mod = isMod(interaction.member);

    const embed = embeds.base('📖 VPS Manager — Command Reference', embeds.COLORS.primary)
      .setDescription('Manage your VPS servers entirely through Discord.\nAll servers run in isolated Docker containers with enforced resource limits.')
      .addFields(
        {
          name: '🖥️ Server Management',
          value: [
            '`/vps create` — Deploy a new VPS (guided wizard)',
            '`/vps list` — List your servers',
            '`/vps info <name>` — View server details + controls',
            '`/vps start/stop/restart <name>` — Power controls',
            '`/vps delete <name>` — Permanently delete a server',
            '`/vps reinstall <name>` — Wipe and reinstall OS',
          ].join('\n'),
        },
        {
          name: '🔑 SSH Access',
          value: [
            '`/vps ssh <name>` — View SSH credentials (private)',
            '`/vps ssh-reset <name>` — Reset SSH password',
            '`/vps logs <name>` — View recent container logs',
          ].join('\n'),
        },
        {
          name: '📊 Monitoring',
          value: [
            '`/vps stats <name>` — Live CPU, RAM, disk, network',
          ].join('\n'),
        },
        {
          name: '👥 User Access',
          value: [
            '`/vps users <name> list` — List users with access',
            '`/vps users <name> add @user` — Grant access',
            '`/vps users <name> remove @user` — Revoke access',
          ].join('\n'),
        },
      );

    if (admin || mod) {
      embed.addFields({
        name: '🛡️ Admin Commands',
        value: [
          '`/vps suspend <name>` — Suspend a server',
          '`/vps unsuspend <name>` — Unsuspend a server',
          '`/admin list-all` — View all servers on the host',
          '`/admin audit` — View administrative audit log',
          '`/admin stats` — Overall system statistics',
          '`/admin purge-stats` — Clean up old monitoring data',
        ].join('\n'),
      });
    }

    embed.addFields({
      name: '💡 Tips',
      value: [
        '• Click buttons on `/vps info` for quick actions',
        '• SSH credentials are shown only to you (ephemeral)',
        `• SSH into your server: \`ssh root@<host> -p <port>\``,
        '• Resource limits are enforced at the kernel level',
      ].join('\n'),
    });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
