import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' — собранный сайт работает из любой подпапки (GitHub Pages: /<репозиторий>/).
// Тесты ядра и модуля распознавания идут через встроенный в Node запуск тестов (npm test), без Vite.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { host: true },
});
