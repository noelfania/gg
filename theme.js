/* 色のテーマ。色そのものは style.css の [data-theme] に書く
 * 画面が描かれる前に決めて色のちらつきを防ぐため、<head> で style.css の後に読み込む */
(() => {
  const KEY = 'memo.theme';
  const THEMES = ['obang', 'sanggeuk', 'sangsaeng'];
  const root = document.documentElement;

  const saved = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };

  // アドレスバーとタブのアイコンは CSS の変数を使えないので、計算した色を入れる
  const paintBrowser = () => {
    const color = (name) => getComputedStyle(root).getPropertyValue(name).trim();
    const main = color('--c-main');
    const logo = color('--c-logo');
    if (!main || !logo) return; // style.css を読み込めなかった
    document.querySelector('meta[name="theme-color"]').content = main;
    const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${logo}"/><path d="M8.5 22.5V14.5a3.75 3.75 0 0 1 7.5 0v8M16 14.5a3.75 3.75 0 0 1 7.5 0v8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    document.querySelector('link[rel="icon"]').href = `data:image/svg+xml,${encodeURIComponent(icon)}`;
  };

  const markButtons = () => {
    document.querySelectorAll('button[data-theme]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.theme === root.dataset.theme));
    });
  };

  const apply = (name) => {
    root.dataset.theme = THEMES.includes(name) ? name : THEMES[0];
    paintBrowser();
    markButtons();
  };

  apply(saved());
  document.addEventListener('DOMContentLoaded', markButtons);
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[data-theme]');
    if (!button) return;
    apply(button.dataset.theme);
    try {
      localStorage.setItem(KEY, root.dataset.theme);
    } catch {}
  });
})();
