const express = require('express');
const path = require('path');
const syncRoutes = require('./routes/syncRoutes');
const errorHandler = require('./middleware/errorHandler');

function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const frontendDir = path.resolve(__dirname, '../../frontend');
  app.use(express.static(frontendDir));
  app.use('/api', syncRoutes);
  app.use(errorHandler);

  return app;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`SyncFlow dashboard running at http://127.0.0.1:${PORT}`);
  });
}

module.exports = { createApp };
