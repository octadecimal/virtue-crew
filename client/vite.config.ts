import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { defineConfig, type Plugin } from 'vite';
import { notificationWorkerCode, notificationWorkerSource } from './notification-worker.build';

const workerName = 'notification-worker.js';
const notificationWorker: Plugin = {
  name: 'notification-worker',
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      if (request.url?.split('?')[0] !== `/${workerName}`) return next();
      try {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        response.setHeader('Cache-Control', 'no-cache');
        response.end(await notificationWorkerCode());
      } catch (error) {
        next(error);
      }
    });
  },
  async buildStart() {
    if (this.environment.config.command !== 'build' || this.environment.config.mode.startsWith('android')) return;
    this.addWatchFile(notificationWorkerSource);
    this.emitFile({ type: 'asset', fileName: workerName, source: await notificationWorkerCode() });
  },
};

export default defineConfig({
  plugins: [react(), notificationWorker],
  css: { postcss: { plugins: [tailwindcss(), autoprefixer()] } },
  server: {
    proxy: {
      '/api/chat/socket.io': { target: 'http://localhost:3000', ws: true },
      '/api': 'http://localhost:3000',
    },
  },
});
