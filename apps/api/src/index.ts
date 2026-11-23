import { createApp } from './app.ts';

const app = createApp();
const port = Number(process.env.PORT ?? 3333);

const server = app.listen(port, () => {
  console.log(`api listening on :${port}`);
});

async function stop(signal: string): Promise<void> {
  console.log(`received ${signal}, shutting down`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.exit(0);
}

process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
