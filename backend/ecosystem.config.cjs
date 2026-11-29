// PM2 process definition for the Ubuntu + Nginx deployment in
// docs/PRODUCTION-DEPLOYMENT.md.
//
//   pm2 start ecosystem.config.cjs
//   pm2 save
//
// One process only, on purpose: Socket.IO rooms live in memory and menu images
// are written to a single uploads folder, so a second instance would break live
// updates and split uploaded files.
//
// This file uses .cjs because package.json sets "type": "module"; PM2 loads it
// with require().
const path = require("node:path");

module.exports = {
  apps: [
    {
      name: "emeza-api",
      script: path.join(__dirname, "server", "index.js"),
      // Also fixes where dotenv finds .env (server/index.js reads it from cwd).
      cwd: __dirname,
      // "fork" with 1 instance: see the note above. Do not switch to "cluster".
      exec_mode: "fork",
      instances: 1,
      // A crash loop caused by bad DATABASE_* values backs off instead of
      // spinning at full CPU.
      exp_backoff_restart_delay: 200,
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production",
        // Nginx proxies https://<domain>/api to this port. 3001 is also the
        // default in server/index.js, so keep the two in step.
        PORT: 3001,
      },
      // Everything else (JWT_SECRET, WEB_ORIGIN, DATABASE_*, UPLOAD_DIR,
      // TRUST_PROXY) is read from the .env file in cwd. Secrets are not
      // duplicated here so this file can stay in git.
      time: true,
    },
  ],
};
