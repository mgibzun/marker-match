import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Заглушка каркаса. Интерфейс пишет сессия B (этап 3 плана).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <p>Подбор маркеров: каркас проекта.</p>
  </StrictMode>,
);
