/* 色のテーマと本文の文字サイズ。色そのものは style.css の [data-theme] に書く
 * 画面が描かれる前に決めてちらつきを防ぐため、<head> で style.css の後に読み込む */
(() => {
  const THEME_KEY = 'memo.theme';
  const SIZE_KEY = 'memo.textSize';
  const THEMES = ['obang', 'sanggeuk', 'sangsaeng'];
  const SIZES = ['100', '90', '80', '70']; // %。先頭が初期値
  const root = document.documentElement;
  let textSize = SIZES[0];

  const saved = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };

  const save = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {}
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
    document.querySelectorAll('button[data-text-size]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.textSize === textSize));
    });
  };

  const applyTheme = (name) => {
    root.dataset.theme = THEMES.includes(name) ? name : THEMES[0];
    paintBrowser();
    markButtons();
  };

  const applyTextSize = (size) => {
    textSize = SIZES.includes(size) ? size : SIZES[0];
    root.style.setProperty('--text-scale', textSize / 100);
    markButtons();
  };

  applyTheme(saved(THEME_KEY));
  applyTextSize(saved(SIZE_KEY));
  document.addEventListener('DOMContentLoaded', markButtons);
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[data-theme], button[data-text-size]');
    if (!button) return;
    if (button.dataset.theme) {
      applyTheme(button.dataset.theme);
      save(THEME_KEY, root.dataset.theme);
    } else {
      applyTextSize(button.dataset.textSize);
      save(SIZE_KEY, textSize);
    }
  });
})();
