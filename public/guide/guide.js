// Справка откроется без интернета, даже если в само приложение ещё не заходили.
// 'dev' — сервер разработки, там сервис-воркера нет (см. src/app/update.ts).
const version = document.querySelector('meta[name="app-version"]')?.content;
if (version !== 'dev' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('../sw.js', { updateViaCache: 'none' }).catch(() => undefined);
}

// Ссылка ведёт к вопросу — сразу показываем ответ.
const showAnswer = () => {
  const target = document.getElementById(location.hash.slice(1));
  if (target instanceof HTMLDetailsElement) target.open = true;
};
window.addEventListener('hashchange', showAnswer);
showAnswer();
