/**
 * Handler Loader
 * Dynamically loads all command and event files from their directories
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { Collection } = require('discord.js');
const logger = require('../utils/logger');

async function load(client) {
  client.commands = new Collection();
  client.buttons = new Collection();
  client.selects = new Collection();
  client.modals = new Collection();

  // ── Load Commands ──────────────────────────────────────────────────────────
  const commandsPath = path.join(__dirname, '../commands');
  const commandFiles = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));
  
  for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    if (command.data && command.execute) {
      client.commands.set(command.data.name, command);
      logger.debug(`Loaded command: ${command.data.name}`);
    }
  }
  logger.info(`Loaded ${client.commands.size} command(s)`);

  // ── Load Events ────────────────────────────────────────────────────────────
  const eventsPath = path.join(__dirname, '../events');
  const eventFiles = fs.readdirSync(eventsPath).filter(f => f.endsWith('.js'));
  
  for (const file of eventFiles) {
    const event = require(path.join(eventsPath, file));
    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args, client));
    } else {
      client.on(event.name, (...args) => event.execute(...args, client));
    }
    logger.debug(`Loaded event: ${event.name}`);
  }
  logger.info(`Loaded ${eventFiles.length} event(s)`);
}

module.exports = { load };
