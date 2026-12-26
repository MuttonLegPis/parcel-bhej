const { createApp } = require('./app');
const { seedDatabase } = require('./seed');

const { app, db, config } = createApp();
seedDatabase(db);

const server = app.listen(config.port, () => {
  console.log(`LMS server listening on http://localhost:${config.port}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
