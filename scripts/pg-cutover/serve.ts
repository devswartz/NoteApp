// The API only, for the per-user equivalence check (cutover.ts api): no housekeeping, no reminder scheduler, no
// data migrations, no demo seed. The engine comes from the environment (DB_DRIVER, DB_FILE / DATABASE_URL, PG_SCHEMA).
const { createServer } = await import('../../server/app.ts');
const { server } = createServer({ serveWeb: false });
const port = Number(process.env.PORT);
server.listen(port, '127.0.0.1', () => console.log(`cutover api server (${process.env.DB_DRIVER ?? 'sqlite'}) on ${port}`));
process.on('SIGTERM', () => process.exit(0));
