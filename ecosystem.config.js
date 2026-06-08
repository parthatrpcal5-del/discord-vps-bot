// PM2 Process Manager Configuration
// Start with: pm2 start ecosystem.config.js
// Auto-start: pm2 startup && pm2 save

module.exports = {
  apps: [{
    name: 'discord-vps-bot',
    script: 'src/index.js',
    instances: 1,           // Discord bots must run as single instance
    autorestart: true,
    watch: false,
    max_memory_restart: '500M',
    env: { NODE_ENV: 'production' },
    // Graceful shutdown timeout
    kill_timeout: 10000,
    // Wait before restart on crash
    restart_delay: 5000,
    // Log settings
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    error_file: './logs/pm2-error.log',
    out_file: './logs/pm2-out.log',
    merge_logs: true,
  }],
};
