/**
 * Permission System
 * Checks Discord roles and database permissions before any action
 */

'use strict';

const config = require('../config');

const ROLES = {
  ADMIN: 'admin',
  MOD: 'mod',
  USER: 'user',
};

/**
 * Check if a guild member has a given role
 */
function hasRole(member, roleId) {
  if (!roleId) return false;
  return member.roles.cache.has(roleId);
}

/**
 * Returns true if the member is a bot admin
 */
function isAdmin(member) {
  // Guild owner is always admin
  if (member.guild.ownerId === member.id) return true;
  // Check admin role
  if (hasRole(member, config.discord.roles.admin)) return true;
  // Check Discord administrator permission
  if (member.permissions.has('Administrator')) return true;
  return false;
}

/**
 * Returns true if the member is a mod or higher
 */
function isMod(member) {
  return isAdmin(member) || hasRole(member, config.discord.roles.mod);
}

/**
 * Returns true if the member has at least the user role
 */
function isUser(member) {
  return isMod(member) || hasRole(member, config.discord.roles.user);
}

/**
 * Middleware: reply with error if user lacks permission
 * @returns {boolean} true if permitted, false if denied (already replied)
 */
async function requireAdmin(interaction) {
  if (isAdmin(interaction.member)) return true;
  await interaction.reply({
    content: '❌ **Access Denied** — This command requires the Admin role.',
    ephemeral: true,
  });
  return false;
}

async function requireMod(interaction) {
  if (isMod(interaction.member)) return true;
  await interaction.reply({
    content: '❌ **Access Denied** — This command requires the Moderator role or higher.',
    ephemeral: true,
  });
  return false;
}

async function requireUser(interaction) {
  if (isUser(interaction.member)) return true;
  await interaction.reply({
    content: '❌ **Access Denied** — You need the VPS User role to use this bot.',
    ephemeral: true,
  });
  return false;
}

module.exports = { isAdmin, isMod, isUser, requireAdmin, requireMod, requireUser, ROLES };
