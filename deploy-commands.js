/**
 * Deploy Slash Commands to Discord
 * Run this once after setup or when commands change:
 *   node src/deploy-commands.js
 */

'use strict';

require('dotenv').config();

const { REST, Routes } = require('@discordjs/rest');
const fs = require('fs');
const path = require('path');

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !clientId) {
  console.error('❌ DISCORD_TOKEN and DISCORD_CLIENT_ID must be set in .env');
  process.exit(1);
}

const commands = [];
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));

for (const file of commandFiles) {
  const command = require(path.join(commandsPath, file));
  if (command.data) {
    commands.push(command.data.toJSON());
    console.log(`  ✓ Loaded command: /${command.data.name}`);
  }
}

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
  try {
    console.log(`\nDeploying ${commands.length} command(s)...`);
    
    let data;
    if (guildId) {
      // Guild-specific (instant, good for testing)
      data = await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
      console.log(`✅ Deployed ${data.length} command(s) to guild ${guildId}`);
    } else {
      // Global (takes up to 1 hour to propagate)
      data = await rest.put(Routes.applicationCommands(clientId), { body: commands });
      console.log(`✅ Deployed ${data.length} command(s) globally (may take up to 1hr)`);
    }
    
    console.log('\nCommands deployed:');
    data.forEach(cmd => console.log(`  /${cmd.name}`));
  } catch (err) {
    console.error('❌ Failed to deploy commands:', err);
    process.exit(1);
  }
})();
