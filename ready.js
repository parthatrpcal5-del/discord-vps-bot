'use strict';

const logger = require('../utils/logger');

module.exports = {
  name: 'ready',
  once: true,
  execute(client) {
    logger.info(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    logger.info(`  Bot online: ${client.user.tag}`);
    logger.info(`  Guilds: ${client.guilds.cache.size}`);
    logger.info(`  Commands: ${client.commands.size}`);
    logger.info(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    
    client.user.setPresence({
      activities: [{ name: '/vps help | VPS Manager', type: 3 }],
      status: 'online',
    });
  },
};
