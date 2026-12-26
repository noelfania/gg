/* パスワード生成
 * 作った文字列は保存も送信もしない。閉じたら画面からも消す。覚えるのは文字の種類と長さの設定だけ */
const PASSWORD_KEY = 'memo.password';
const PASSWORD_KINDS = {
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  number: '0123456789',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  symbol: '!#$%&()*+,-./:;<=>?@[]^_{|}~',
};
const passwordSwitches = Object.keys(PASSWORD_KINDS).map((kind) => [kind, $(`password-${kind}`)]);

// 0 以上 max 未満の乱数（max は 256 以下）。余りの偏りが出る値は捨てて引き直す
function randomIndex(max) {
  const limit = 256 - (256 % max);
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte); while (byte[0] >= limit);
  return byte[0] % max;
}

// 選んだ種類の文字がどれも1つ以上入るまで、全体を作り直す（length は種類の数以上）
function makePassword(length, kinds) {
  const sets = kinds.map((kind) => PASSWORD_KINDS[kind]);
  const chars = sets.join('');
  let password;
  do password = Array.from({ length }, () => chars[randomIndex(chars.length)]).join('');
  while (!sets.every((set) => [...password].some((char) => set.includes(char))));
  return password;
}

function drawPassword() {
  const kinds = passwordSwitches.filter(([, input]) => input.checked).map(([kind]) => kind);
  // 最後の1つはオフにできない
  passwordSwitches.forEach(([, input]) => { input.disabled = kinds.length === 1 && input.checked; });
  const length = Number($('password-length').value);
  $('password-count').textContent = length;
  $('password-result').value = makePassword(length, kinds);
}

function restorePasswordSettings() {
  let saved;
  try {
    saved = JSON.parse(load(PASSWORD_KEY));
  } catch {
    return;
  }
  if (!Array.isArray(saved?.kinds)) return;
  if (Number.isInteger(saved.length)) $('password-length').value = saved.length; // 範囲の外の値は input が直す
  const kinds = saved.kinds.filter((kind) => Object.hasOwn(PASSWORD_KINDS, kind));
  if (kinds.length) passwordSwitches.forEach(([kind, input]) => { input.checked = kinds.includes(kind); });
}

function changePasswordSettings() {
  drawPassword();
  store(PASSWORD_KEY, JSON.stringify({
    length: Number($('password-length').value),
    kinds: passwordSwitches.filter(([, input]) => input.checked).map(([kind]) => kind),
  }));
}

restorePasswordSettings();
$('open-password').addEventListener('click', () => {
  closeMenus();
  drawPassword();
  $('password-dialog').showModal();
});
passwordSwitches.forEach(([, input]) => input.addEventListener('change', changePasswordSettings));
$('password-length').addEventListener('input', changePasswordSettings);
$('password-refresh').addEventListener('click', drawPassword);
$('password-copy').addEventListener('click', () => copyCode($('password-copy'), $('password-result').value));
$('password-close').addEventListener('click', () => $('password-dialog').close());
$('password-dialog').addEventListener('click', (event) => {
  if (event.target === $('password-dialog')) $('password-dialog').close();
});
$('password-dialog').addEventListener('close', () => { $('password-result').value = ''; });
