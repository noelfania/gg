const { supabaseUrl, supabaseKey } = window.MEMO_CONFIG;
const db = window.supabase.createClient(supabaseUrl, supabaseKey);

const $ = (id) => document.getElementById(id);
const SPLIT_KEY = 'memo.split';
const LAST_KEY = 'memo.last';
const HANGUL_KEY = 'memo.hangul';
const SIDE_KEY = 'memo.side'; // 記法の欄を隠しているとき '0'
const OLD_DRAFT_PREFIX = 'memo.draft.'; // 以前の版が残した下書き。起動時に消すだけ
// Keep the karaoke list in the existing notes table without showing it as a regular note.
const KARAOKE_PREFIX = '<!-- mmm:karaoke -->\n';
const EXTERNAL_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3M11 4h5v5M16 4l-7 7"/></svg>';

let nextKey = 1;
let tabs = [];
let activeKey = null;
let karaokeActive = false;
let itemsActive = false; // 「家」メニュー（items.js）と「요리 레시피」（recipes.js）
let funPage = 'karaoke'; // 「エンタメ」で最後に見ていたタブ
let karaoke = newDoc();

// 改行は標準（CommonMark）に合わせる。Enter 1回だけでは改行しない
marked.setOptions({ gfm: true, breaks: false });

// 文中のリンクは新しいタブで開き、書きかけの画面を残す（ページ内の # リンクは除く）
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName !== 'A' || !node.hasAttribute('href') || node.getAttribute('href').startsWith('#')) return;
  node.setAttribute('target', '_blank');
  node.setAttribute('rel', 'noopener noreferrer');
});

/* ドキュメント（メモ・노래방共通） */
function newDoc(fields = {}) {
  return {
    key: nextKey++,
    noteId: null,
    content: '',
    saved: '',
    mode: 'view', // 'edit' | 'view'
    savedAt: null,
    saving: false,
    pending: false,
    finishPending: false,
    error: '',
    ...fields,
  };
}

function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text));
}

async function copyCode(button, text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast('コピーできませんでした。文字を選んでコピーしてください', { error: true });
    return;
  }
  button.textContent = '✓ コピー済み';
  clearTimeout(button.copyTimer);
  button.copyTimer = setTimeout(() => { button.textContent = 'コピー'; }, 1500);
}

// コードブロックの右上にコピーボタンを付ける。横に長いコードを送っても動かないように、外側の箱に置く
function addCopyButtons(node) {
  node.querySelectorAll('pre').forEach((pre) => {
    const text = pre.textContent.replace(/\n$/, '');
    if (!text) return;
    const box = document.createElement('div');
    box.className = 'code-block';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.textContent = 'コピー';
    button.title = 'コードをコピー';
    button.addEventListener('click', () => copyCode(button, text));
    pre.replaceWith(box);
    box.append(pre, button);
  });
}

function activeTab() {
  return tabs.find((tab) => tab.key === activeKey) || null;
}

function activeDoc() {
  if (itemsActive) return null;
  return karaokeActive ? karaoke : activeTab();
}

function isDirty(doc) {
  return doc.content !== doc.saved;
}

function hasUnsaved() {
  return tabs.some(isDirty) || isDirty(karaoke);
}

function tabTitle(content) {
  const line = content.split('\n').map((text) => text.trim()).find(Boolean);
  if (!line) return '新しいメモ';
  return line.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)+/, '').replace(/[*_`~]/g, '').trim() || '新しいメモ';
}

/* 保存領域 */
function store(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

function load(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// メモの内容や id はブラウザに残さない。以前の版が残したものも消す
function purgeNoteData() {
  try {
    Object.keys(localStorage).filter((key) => key.startsWith(OLD_DRAFT_PREFIX)).forEach((key) => localStorage.removeItem(key));
  } catch {}
  if (!['karaoke', 'recipes', 'items'].includes(load(LAST_KEY))) store(LAST_KEY, null);
}

/* フィードバック */
function toast(message, { error = false } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' is-error' : ''}`;
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', '閉じる');
  const dismiss = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  };
  close.addEventListener('click', dismiss);
  el.append(text, close);
  $('toasts').append(el);
  if (!error) setTimeout(dismiss, 3000);
}

function confirmDialog(message, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const dialog = $('confirm-dialog');
    $('confirm-message').textContent = message;
    $('confirm-ok').textContent = ok;
    $('confirm-ok').className = danger ? 'danger' : 'primary';
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
    (danger ? dialog.querySelector('button[value="cancel"]') : $('confirm-ok')).focus();
  });
}

// 保存中の表示。終わるまで他の操作を止める。返す関数で閉じる
const SAVING_SLOW_MS = 10000;
const savingDialog = $('saving-dialog');

function openSaving() {
  $('saving-text').textContent = '保存中…';
  $('saving-later').hidden = true;
  savingDialog.showModal();
  // 通信が止まっても、画面に閉じ込めない（保存は続く）
  const slow = setTimeout(() => {
    $('saving-text').textContent = '時間がかかっています。通信を確認してください。';
    $('saving-later').hidden = false;
  }, SAVING_SLOW_MS);
  return () => {
    clearTimeout(slow);
    savingDialog.close();
  };
}

savingDialog.addEventListener('cancel', (event) => event.preventDefault()); // Esc では閉じない
$('saving-later').addEventListener('click', () => savingDialog.close());

// メモの削除は、タブのタイトルを2回入力したときだけ（大切なデータを誤って消さないため）
const sameTitle = (a, b) => [a, b].map((text) => text.normalize('NFC').replace(/\s+/g, ' ').trim()).every((text, _, all) => text && text === all[0]);
let deleteTitle = '';

const deleteInputs = () => [$('delete-title'), $('delete-title-again')];
const deleteReady = () => deleteInputs().every((input) => sameTitle(input.value, deleteTitle));

function resetDeleteDialog(title = '') {
  deleteTitle = title;
  $('delete-message').textContent = title && `「${title}」を削除します。元に戻せません。\n削除するには、タブのタイトルを2回入力してください。`;
  for (const input of deleteInputs()) input.value = '';
  $('delete-ok').disabled = true;
}

function confirmDeleteTab(title) {
  return new Promise((resolve) => {
    const dialog = $('delete-dialog');
    resetDeleteDialog(title);
    dialog.returnValue = '';
    dialog.addEventListener('close', () => {
      const ok = dialog.returnValue === 'ok' && deleteReady();
      resetDeleteDialog();
      renderHangul();
      resolve(ok);
    }, { once: true });
    dialog.showModal();
    renderHangul();
    $('delete-title').focus();
  });
}

for (const input of deleteInputs()) {
  input.addEventListener('input', () => { $('delete-ok').disabled = !deleteReady(); });
  for (const type of ['paste', 'drop']) input.addEventListener(type, (event) => event.preventDefault()); // 自分で入力してもらう
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault(); // Enter で「キャンセル」が押されるのを防ぐ
    if (event.isComposing || event.keyCode === 229 || event.repeat) return;
    if (input === $('delete-title')) $('delete-title-again').focus();
    else $('delete-ok').click(); // 一致するまでは無効
  });
}

function formatTime(date) {
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('ja-JP', today
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderStatus() {
  const doc = activeDoc();
  const el = karaokeActive ? $('karaoke-status') : $('status');
  if (!doc) return;
  let text = '';
  let className = '';
  if (doc.saving) text = '保存中…';
  else if (doc.error && isDirty(doc)) [text, className] = ['保存できませんでした', 'is-error'];
  else if (isDirty(doc)) [text, className] = ['未保存の変更', 'is-dirty'];
  else if (doc.savedAt) text = `最終保存 ${formatTime(doc.savedAt)}`;
  el.textContent = text;
  el.className = `status${className ? ` ${className}` : ''}`;
}

/* 画面 */
// 上のメニュー（エンタメ・家・メモ）は、今の画面から決まる
const activeMenu = () => {
  if (itemsActive) return window.recipesMode?.() ? 'fun' : 'home';
  return karaokeActive ? 'fun' : 'memo';
};

function renderMenus() {
  const menu = activeMenu();
  for (const name of ['fun', 'home', 'memo']) {
    if (name === menu) $(`menu-${name}`).setAttribute('aria-current', 'page');
    else $(`menu-${name}`).removeAttribute('aria-current');
  }
  for (const id of ['karaoke-tab', 'recipes-tab']) $(id).hidden = menu !== 'fun';
  for (const id of ['plan-tab', 'items-tab', 'sizes-tab', 'stains-tab']) $(id).hidden = menu !== 'home';
  $('add-tab').hidden = menu !== 'memo';
}

function renderTabs() {
  renderMenus();
  document.querySelectorAll('.note-tab').forEach((el) => el.remove());
  for (const tab of tabs) {
    const button = document.createElement('button');
    const title = tabTitle(tab.content);
    button.type = 'button';
    button.className = 'tab note-tab';
    button.hidden = activeMenu() !== 'memo';
    button.classList.toggle('dirty', isDirty(tab));
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(!karaokeActive && !itemsActive && tab.key === activeKey));
    button.textContent = title;
    button.title = title;
    button.addEventListener('click', async () => {
      if (tab !== activeDoc() && await canLeave()) selectTab(tab.key);
    });
    $('tabs').append(button);
  }
  $('karaoke-tab').setAttribute('aria-selected', String(karaokeActive));
  $('karaoke-tab').classList.toggle('dirty', isDirty(karaoke));
}

function scrollActiveTab() {
  document.querySelector('#tabs [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// 表示画面のチェックボックスを押せるようにする（番号は toggleTask と同じ数え方）
function enableTasks(node) {
  node.querySelectorAll('li input[type="checkbox"]').forEach((box, index) => {
    box.disabled = false;
    box.dataset.task = String(index);
    box.setAttribute('aria-label', 'チェック');
  });
}

/* 閲覧画面の行番号。表示された段落・項目・表の行・コードの行に、原文の行番号（data-line）を付ける。数字は CSS で左端に出す
 * 改行の記号なしで次の行につながる文は、最初の行の番号だけになる */
const BLOCK_TAGS = /^(P|UL|OL|DIV|PRE|BLOCKQUOTE|TABLE|HR|H[1-6])$/;

function numberLines(node, text) {
  const blocks = markdownBlocks(text);
  if (blocks?.length !== node.children.length) return; // HTML を書いたときなど、原文と対応が取れない
  const rows = text.split(/\r?\n/).map((row) => row.trim());
  let last = -1;

  const mark = (element, line) => {
    if (!element || line <= last) return;
    element.dataset.line = line + 1;
    last = line;
  };

  // 段落の中の改行（行末の \ か空白2つ）の後にも番号を付ける
  const markBreaks = (element, start) => {
    let line = start;
    const visit = (parent) => [...parent.childNodes].forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        line += child.data.split('\n').length - 1;
      } else if (child.nodeName === 'BR') {
        line += 1;
        const place = document.createElement('span');
        child.after(place);
        mark(place, line);
      } else if (!BLOCK_TAGS.test(child.nodeName)) {
        visit(child);
      }
    });
    visit(element);
  };

  const markText = (element, token, line) => {
    mark(element, line);
    if (!/<br/i.test(token.raw)) markBreaks(element, line);
  };

  const markCode = (element, token, start) => {
    const code = element.querySelector('code');
    const first = token.codeBlockStyle === 'indented' ? start : start + 1; // ``` の行は表示されない
    const parts = code.textContent.replace(/\n$/, '').split('\n').map((row, index) => {
      const span = document.createElement('span');
      span.textContent = row;
      mark(span, first + index);
      return span;
    });
    code.replaceChildren(...parts.flatMap((span) => [span, '\n']));
  };

  // 入れ子の中は字下げや > が外れているので、最初の行の文字で原文の行を探す
  const findLine = (token, from) => {
    const head = token.raw.replace(/^\n+/, '').split('\n')[0].trim();
    const line = rows.findIndex((row, index) => index >= from && row.endsWith(head));
    return line < 0 ? from : line;
  };

  const markInner = (element, tokens, start) => {
    const elements = [...element.children].filter((child) => BLOCK_TAGS.test(child.nodeName));
    let parts = tokens.filter(({ type }) => type !== 'space' && type !== 'def');
    // 項目の間に空行がないリストの文は、段落にならず項目に直接入る
    if (parts.length !== elements.length) parts = parts.filter(({ type }) => type !== 'text');
    if (parts.length !== elements.length) return;
    let from = element.nodeName === 'LI' && parts[0] !== tokens[0] ? start + 1 : start;
    parts.forEach((token, index) => {
      const line = findLine(token, from);
      markBlock(elements[index], token, line);
      from = Math.max(line, last) + 1;
    });
  };

  const markBlock = (element, token, start) => {
    if (token.type === 'list') {
      let from = start;
      token.items.forEach((item, index) => {
        const li = element.children[index];
        const line = findLine(item, from);
        if (li.firstElementChild?.nodeName !== 'P') markText(li, item, line);
        markInner(li, item.tokens, line);
        from = Math.max(line, last) + 1;
      });
    } else if (token.type === 'blockquote') {
      markInner(element, token.tokens, start);
    } else if (token.type === 'table') {
      // 2行目は区切りの行なので表示されない
      element.querySelectorAll('tr').forEach((row, index) => mark(row.cells[0], start + index + (index ? 1 : 0)));
    } else if (token.type === 'code') {
      markCode(element, token, start);
    } else if (token.type === 'paragraph' || token.type === 'text') {
      markText(element, token, start);
    } else {
      mark(element, start);
    }
  };

  blocks.forEach(({ start, token }, index) => markBlock(node.children[index], token, start));
}

/* 目次。見出しの階層を、広い画面では閲覧欄の左に、狭い画面ではツールバーの「目次」に出す。編集中の目次は renderOutline() */
// headings は [{ level, text, go }]。go は押したときの移動
function headingTree(headings) {
  const root = document.createElement('ul');
  const parents = [{ level: 0, list: root }];
  headings.forEach(({ level, text, go }) => {
    while (parents[parents.length - 1].level >= level) parents.pop();
    const parent = parents[parents.length - 1];
    parent.list ??= parent.item.appendChild(document.createElement('ul'));
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = text;
    button.addEventListener('click', go);
    item.append(button);
    parent.list.append(item);
    parents.push({ level, item, list: null });
  });
  return root;
}

const HEADING_GAP = 12; // 目次で移動したとき、見出しの上に空ける高さ

function renderToc() {
  const viewer = $('viewer');
  const nodes = [...viewer.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((node) => node.textContent.trim());
  const headings = nodes.map((node) => ({
    level: Number(node.nodeName[1]),
    text: node.textContent,
    go: () => {
      closeMenus();
      viewer.scrollTop += node.getBoundingClientRect().top - viewer.getBoundingClientRect().top - HEADING_GAP;
    },
  }));
  for (const id of ['toc', 'toc-menu']) $(id).hidden = !headings.length;
  for (const id of ['toc-tree', 'toc-menu-tree']) $(id).replaceChildren(headingTree(headings));
}

function renderViewer(tab) {
  $('viewer').innerHTML = renderMarkdown(tab.content);
  addCopyButtons($('viewer'));
  numberLines($('viewer'), tab.content);
  enableTasks($('viewer'));
  renderToc();
}

function renderNote() {
  const tab = karaokeActive || itemsActive ? null : activeTab();
  $('note').hidden = !tab;
  for (const id of ['toc', 'toc-menu']) $(id).hidden = true; // 閲覧中だけ renderToc が出す
  $('empty').hidden = karaokeActive || itemsActive || Boolean(tab);
  if (!tab) return;

  const editing = tab.mode === 'edit';
  $('save').hidden = !editing;
  $('cancel').hidden = !editing;
  $('edit').hidden = editing;
  $('editor').hidden = !editing;
  $('viewer').hidden = editing;
  $('guide').hidden = !editing;
  $('preview-toggle').hidden = !editing;
  $('diff-toggle').hidden = !editing;

  if (editing) {
    if ($('source').value !== tab.content) $('source').value = tab.content;
    noteEditor.refresh();
  } else {
    renderViewer(tab);
  }
}

function parseKaraoke(text) {
  const groups = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      current = { title: line.replace(/^#+\s*/, ''), songs: [] };
      groups.push(current);
      continue;
    }
    if (!current) {
      current = { title: '', songs: [] };
      groups.push(current);
    }
    current.songs.push(line);
  }
  return groups;
}

function youtubeSearch(query) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

function songLink(className, href) {
  const link = document.createElement('a');
  link.className = className;
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function songButton(label, title, href) {
  const link = songLink('song-btn', href);
  link.textContent = label;
  link.title = title;
  link.setAttribute('aria-label', title);
  return link;
}

function renderSongs() {
  const container = $('karaoke-links');
  container.replaceChildren();
  const groups = parseKaraoke(karaoke.content);

  if (!groups.some((group) => group.songs.length)) {
    const empty = document.createElement('p');
    empty.className = 'karaoke-empty';
    empty.textContent = 'まだ曲がありません。「編集」から追加してください。';
    container.append(empty);
  }

  for (const group of groups) {
    const section = document.createElement('section');
    section.className = 'karaoke-group';
    if (group.title) {
      const heading = document.createElement('h3');
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = String(group.songs.length);
      heading.append(group.title, count);
      section.append(heading);
    }
    const list = document.createElement('ol');
    list.className = 'song-grid';
    const isEtc = group.title.trim().toUpperCase() === 'ETC';
    group.songs.forEach((song, index) => {
      const item = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(index + 1);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = song;

      if (isEtc) {
        const link = songLink('song', youtubeSearch(song));
        link.append(num, name);
        link.insertAdjacentHTML('beforeend', EXTERNAL_ICON);
        item.append(link);
      } else {
        const card = document.createElement('div');
        card.className = 'song';
        const actions = document.createElement('span');
        actions.className = 'song-actions';
        actions.append(
          songButton('노래방', `${song} — YouTube 노래방 검색`, youtubeSearch(`노래방 ${song}`)),
          songButton('원곡', `${song} — YouTube 검색`, youtubeSearch(song)),
          songButton('가사', `${song} — Google 가사 검색`, `https://www.google.com/search?q=${encodeURIComponent(`${song} 가사`)}`),
        );
        card.append(num, name, actions);
        item.append(card);
      }
      list.append(item);
    });
    section.append(list);
    container.append(section);
  }
}

function renderKaraoke() {
  $('karaoke').hidden = !karaokeActive || itemsActive;
  if (!karaokeActive || itemsActive) return;

  const editing = karaoke.mode === 'edit';
  $('karaoke-save').hidden = !editing;
  $('karaoke-cancel').hidden = !editing;
  $('karaoke-edit').hidden = editing;
  $('karaoke-source').hidden = !editing;
  $('karaoke-links').hidden = editing;

  if (editing) {
    if ($('karaoke-source').value !== karaoke.content) $('karaoke-source').value = karaoke.content;
  } else {
    renderSongs();
  }
}

function render() {
  renderTabs();
  renderNote();
  renderKaraoke();
  window.renderItems?.(); // items.js
  renderSide();
  renderHangul();
  renderStatus();
}

// 編集を終えてよければ true。変更があれば、破棄してよいか確認する
async function leaveEdit() {
  const doc = activeDoc();
  if (doc?.mode !== 'edit') return true;
  if (doc.saving) return false;
  if (isDirty(doc) && !(await confirmDialog('保存していない変更があります。破棄しますか？', { ok: '破棄', danger: true }))) return false;
  doc.content = doc.saved;
  doc.error = '';
  doc.mode = 'view';
  if (doc !== karaoke && !doc.noteId) removeTab(doc); // 一度も保存していない新しいメモ
  return true;
}

// 今の画面から移ってよいか
async function canLeave() {
  return itemsActive ? leaveItemEdit() : leaveEdit();
}

function focusEditor() {
  const doc = activeDoc();
  if (doc?.mode === 'edit') (karaokeActive ? $('karaoke-source') : $('source')).focus();
}

function selectTab(key) {
  karaokeActive = false;
  itemsActive = false;
  activeKey = key;
  store(LAST_KEY, null);
  render();
  scrollActiveTab();
  focusEditor();
}

function selectKaraoke() {
  funPage = 'karaoke';
  karaokeActive = true;
  itemsActive = false;
  store(LAST_KEY, 'karaoke');
  render();
  scrollActiveTab();
  focusEditor();
}

function addTab() {
  noteEditor.setPreview(false);
  const empty = tabs.find((tab) => !tab.content.trim());
  if (empty) {
    empty.mode = 'edit';
    selectTab(empty.key);
    return;
  }
  const tab = newDoc({ mode: 'edit' });
  tabs.push(tab);
  selectTab(tab.key);
}

function removeTab(tab) {
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  tabs.splice(index, 1);
  const neighbor = tabs[index] || tabs[index - 1];
  activeKey = neighbor ? neighbor.key : null;
  render();
}

function startEdit() {
  if (itemsActive) {
    window.startItemEdit?.();
    return;
  }
  const doc = activeDoc();
  if (!doc || doc.mode === 'edit') return;
  doc.mode = 'edit';
  noteEditor.setPreview(false);
  render();
  focusEditor();
}

function finishEdit() {
  const doc = activeDoc();
  if (doc?.mode === 'edit') saveDoc(doc, { finish: true });
}

async function cancelEdit() {
  if (itemsActive) await window.cancelItemEdit?.();
  else if (activeDoc()?.mode === 'edit' && await leaveEdit()) render();
}

function closeMenus() {
  document.querySelectorAll('details.menu[open]').forEach((menu) => { menu.open = false; });
}

/* CRUD */
async function loadNotes() {
  const { data, error } = await db
    .from('notes')
    .select('id, content, updated_at')
    .order('created_at', { ascending: true });
  if (error) throw error;

  const karaokeNote = data.find((note) => note.content.startsWith(KARAOKE_PREFIX));
  const karaokeText = karaokeNote ? karaokeNote.content.slice(KARAOKE_PREFIX.length) : '';
  karaoke = newDoc({
    noteId: karaokeNote?.id ?? null,
    content: karaokeText,
    saved: karaokeText,
    savedAt: karaokeNote ? new Date(karaokeNote.updated_at) : null,
  });
  tabs = data.filter((note) => !note.content.startsWith(KARAOKE_PREFIX)).map((note) => newDoc({
    noteId: note.id,
    content: note.content,
    saved: note.content,
    savedAt: new Date(note.updated_at),
  }));

  const last = load(LAST_KEY);
  karaokeActive = last === 'karaoke';
  itemsActive = ['items', 'recipes'].includes(last);
  window.showRecipes?.(last === 'recipes');
  funPage = last === 'recipes' ? 'recipes' : 'karaoke';
  // 最後に保存したメモを開く。同じ時刻なら新しく作った方
  activeKey = tabs.reduce((latest, tab) => (latest && latest.savedAt > tab.savedAt ? latest : tab), null)?.key ?? null;
  render();
}

function persist(doc, content) {
  const body = doc === karaoke ? KARAOKE_PREFIX + content : content;
  const query = doc.noteId
    ? db.from('notes').update({ content: body, updated_at: new Date().toISOString() }).eq('id', doc.noteId)
    : db.from('notes').insert({ content: body });
  return query.select('id, updated_at').maybeSingle();
}

async function saveDoc(doc, { finish = false } = {}) {
  if (doc.saving) {
    doc.pending = true;
    doc.finishPending ||= finish;
    return;
  }

  const isKaraoke = doc === karaoke;
  if (!isKaraoke && !doc.content.trim()) {
    if (!finish) return;
    if (doc.noteId) toast('空のメモは保存できません。不要ならメニューから削除してください。', { error: true });
    else removeTab(doc);
    return;
  }
  if (!isDirty(doc) && (doc.noteId || isKaraoke)) {
    if (finish) {
      doc.mode = 'view';
      render();
    }
    return;
  }

  const hadError = Boolean(doc.error);
  const closeSaving = finish ? openSaving() : null;
  doc.saving = true;
  doc.error = '';
  renderStatus();
  const content = doc.content;
  let data = null;
  let error = null;
  try {
    ({ data, error } = await persist(doc, content));
  } catch (reason) {
    error = reason;
  }
  doc.saving = false;
  closeSaving?.();
  if (!isKaraoke && !tabs.includes(doc)) return;

  if (error || !data) {
    doc.error = error ? error.message : 'メモが見つかりません。';
    doc.pending = false;
    doc.finishPending = false;
    if (finish || !hadError) toast(`保存できませんでした: ${doc.error}`, { error: true });
    renderStatus();
    return;
  }

  doc.noteId = data.id;
  doc.saved = content;
  doc.savedAt = new Date(data.updated_at);

  if (doc.pending) {
    const nextFinish = doc.finishPending || finish;
    doc.pending = false;
    doc.finishPending = false;
    await saveDoc(doc, { finish: nextFinish });
    return;
  }

  if (finish && doc.content === content) {
    doc.mode = 'view';
    render();
  } else {
    renderTabs();
    renderStatus();
    if (doc === activeTab() && activeDoc() === doc && doc.mode === 'edit') noteEditor.refresh(); // 差分で比べる内容が変わった
  }
}

async function deleteTab() {
  closeMenus();
  const tab = activeTab();
  if (!tab) return;

  const untouched = !tab.noteId && !tab.content.trim();
  if (tab.saving) {
    toast('保存中です。少し待ってから削除してください。', { error: true });
    return;
  }
  if (!untouched && !(await confirmDeleteTab(tabTitle(tab.content)))) return;

  if (tab.noteId) {
    const { error } = await db.from('notes').delete().eq('id', tab.noteId);
    if (error) {
      toast(`削除できませんでした: ${error.message}`, { error: true });
      return;
    }
  }
  removeTab(tab);
  if (!untouched) toast('削除しました。');
}

function downloadFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadTab() {
  closeMenus();
  const tab = activeTab();
  if (!tab) return;
  const name = tabTitle(tab.content).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'memo';
  downloadFile(`${name}.md`, tab.content, 'text/markdown;charset=utf-8');
}

/* チェックリスト */
const TASK_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(?=\][ \t])/;

function toggleTask(content, index) {
  const lines = content.split('\n');
  let fence = null;
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const fenceMatch = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const match = lines[i].match(TASK_RE);
    if (!match) continue;
    if (count++ === index) {
      lines[i] = match[1] + (match[2] === ' ' ? 'x' : ' ') + lines[i].slice(match[0].length);
      return lines.join('\n');
    }
  }
  return null;
}

$('viewer').addEventListener('click', async (event) => {
  const box = event.target.closest('input[type="checkbox"][data-task]');
  const tab = activeTab();
  if (!box || !tab) return;
  const next = toggleTask(tab.content, Number(box.dataset.task));
  if (next == null) {
    event.preventDefault();
    return;
  }
  tab.content = next;
  const saving = saveDoc(tab);
  renderTabs();
  await saving;
  // 保存できなかったチェックは元に戻す（表示中のメモに未保存の変更を残さない）
  if (tab.error && tab.mode === 'view' && isDirty(tab)) {
    tab.content = tab.saved;
    tab.error = '';
    render();
  }
});

/* 編集補助 */
const LIST_RE = /^(\s*)((?:>\s?)*)((?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/;

function replaceText(textarea, start, end, text, selStart = start + text.length, selEnd = selStart) {
  textarea.focus();
  textarea.setSelectionRange(start, end);
  const done = document.execCommand(text ? 'insertText' : 'delete', false, text);
  if (!done) {
    textarea.setRangeText(text, start, end);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  textarea.setSelectionRange(selStart, selEnd);
}

function lineBounds(value, index) {
  const start = value.lastIndexOf('\n', index - 1) + 1;
  const newline = value.indexOf('\n', index);
  return [start, newline === -1 ? value.length : newline];
}

function inCodeFence(value, index) {
  const fences = value.slice(0, index).match(/^\s*(```|~~~)/gm);
  return Boolean(fences && fences.length % 2);
}

function indentLines(textarea, outdent) {
  const { value, selectionStart: start, selectionEnd: end } = textarea;
  const multi = value.slice(start, end).includes('\n');
  const lineStart = lineBounds(value, start)[0];
  const blockEnd = lineBounds(value, end > start && value[end - 1] === '\n' ? end - 1 : end)[1];
  const block = value.slice(lineStart, blockEnd);
  const lines = block.split('\n');
  const from = value.slice(0, lineStart).split('\n').length - 1;

  // リストは標準に合わせ、親の項目の文字の位置まで字下げする
  const items = MarkdownGuide.shiftItems(value, from, from + lines.length - 1, outdent);
  if (!items && !outdent && !multi) {
    replaceText(textarea, start, end, '  ');
    return;
  }

  const changed = items || lines.map((line) => (outdent ? line.replace(/^( {1,2}|\t)/, '') : `  ${line}`));
  const replaced = changed.join('\n');
  if (replaced === block) return;

  if (multi) {
    replaceText(textarea, lineStart, blockEnd, replaced, lineStart, lineStart + replaced.length);
  } else {
    const delta = changed[0].length - lines[0].length;
    replaceText(textarea, lineStart, blockEnd, replaced, Math.max(lineStart, start + delta), Math.max(lineStart, end + delta));
  }
}

// カーソルのある行、または選択した行を、隣の行と入れ替える。選択が行頭で終わるときは、その行を含めない
function moveLines(textarea, up) {
  const { value, selectionStart: start, selectionEnd: end } = textarea;
  const blockStart = lineBounds(value, start)[0];
  const blockEnd = lineBounds(value, end > start && value[end - 1] === '\n' ? end - 1 : end)[1];
  if (up ? blockStart === 0 : blockEnd === value.length) return;

  const block = value.slice(blockStart, blockEnd);
  const [otherStart, otherEnd] = lineBounds(value, up ? blockStart - 1 : blockEnd + 1);
  const other = value.slice(otherStart, otherEnd);
  const shift = (other.length + 1) * (up ? -1 : 1);
  replaceText(
    textarea,
    Math.min(blockStart, otherStart),
    Math.max(blockEnd, otherEnd),
    up ? `${block}\n${other}` : `${other}\n${block}`,
    start + shift,
    Math.min(end + shift, value.length),
  );
  const edge = (up ? blockStart : blockEnd) + shift;
  markdownEditors.get(textarea)?.showLine(textarea.value.slice(0, edge).split('\n').length - 1);
}

function continueList(textarea) {
  const { value, selectionStart: start, selectionEnd: end } = textarea;
  if (start !== end || inCodeFence(value, start)) return false;
  const [lineStart, lineEnd] = lineBounds(value, start);
  const before = value.slice(lineStart, start);
  const [prefix, indent, quote, marker] = before.match(LIST_RE);
  if (!quote && !marker) return false;

  if (before.length === prefix.length && !value.slice(start, lineEnd).trim()) {
    // 空の項目で Enter → リストを終了
    replaceText(textarea, lineStart, lineEnd, '');
    return true;
  }

  let next = '';
  if (marker) {
    next = marker.replace(/\[[xX]\]/, '[ ]').replace(/^\d+/, (num) => String(Number(num) + 1));
  }
  replaceText(textarea, start, end, `\n${indent}${quote}${next}`);
  return true;
}

function toggleWrap(textarea, mark) {
  const { value, selectionStart: start, selectionEnd: end } = textarea;
  const selected = value.slice(start, end);
  if (value.slice(start - mark.length, start) === mark && value.slice(end, end + mark.length) === mark) {
    replaceText(textarea, start - mark.length, end + mark.length, selected, start - mark.length, end - mark.length);
    return;
  }
  replaceText(textarea, start, end, mark + selected + mark, start + mark.length, end + mark.length);
}

// リストの続き・字下げ・行の移動・太字など。メモと持ち物の編集で使う
function markdownKeys(event) {
  if (event.isComposing || event.keyCode === 229) return;
  const mod = event.ctrlKey || event.metaKey;
  if (event.key === 'Tab' && !mod && !event.altKey) {
    event.preventDefault();
    indentLines(event.target, event.shiftKey);
  } else if (event.altKey && !mod && !event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    event.preventDefault();
    moveLines(event.target, event.key === 'ArrowUp');
  } else if (event.key === 'Enter' && !event.shiftKey && !mod && !event.altKey) {
    if (continueList(event.target)) event.preventDefault();
  } else if (mod && !event.shiftKey && !event.altKey && ['b', 'i'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    toggleWrap(event.target, event.key.toLowerCase() === 'b' ? '**' : '_');
  }
}

/* マークダウンの編集欄（メモと持ち物で共通）
 * 入力欄・行番号・プレビュー・分割線・入力ガイドをつなぐ。判定は guide.js
 * - 行番号は、入力欄の後ろに同じ文字を透明で重ね、折り返しても位置をそろえる
 * - 狭い画面では入力欄とプレビューを切り替えて、1つずつ表示する
 * - プレビューは、入力欄で書いている所・見ている所についていく。プレビューを動かしても入力欄は動かない
 * - 「差分」を押すと、プレビューの欄に savedText() からの変更を出す。比べ方は diff.js */
const GUIDE_DELAY = 200;
const CARET_ROOM = 40; // カーソルの行がプレビューの下端で切れないように空ける高さ
const markdownEditors = new WeakMap(); // 入力欄 -> 編集欄

// 見出しの原文から、記号を除いた文字を取り出す
function headingText(raw) {
  const box = document.createElement('template');
  box.innerHTML = DOMPurify.sanitize(marked.parseInline(raw));
  return box.content.textContent.trim();
}

// 画面に出る段落・リスト・コードなどが、原文の何行目から何行目までか（end は次の行、token は marked の解析結果）。分からなければ null
function markdownBlocks(text) {
  // marked は行頭のタブを空白にしてから分けるので、同じ形にして探す
  const src = text.replace(/\r\n?/g, '\n').replace(/^( *)(\t+)/gm, (_, spaces, tabs) => spaces + '    '.repeat(tabs.length));
  const blocks = [];
  let pos = 0;
  let line = 0;
  for (const token of marked.lexer(text)) {
    const { type, raw } = token;
    if (type === 'space' || type === 'def') continue;
    const body = raw.replace(/^\n+|\n+$/g, '');
    const found = src.indexOf(body, pos);
    if (found < 0) return null;
    line += src.slice(pos, found).split('\n').length - 1;
    const start = line;
    line += body.split('\n').length - 1;
    pos = found + body.length;
    blocks.push({ start, end: line + 1, token });
  }
  return blocks;
}

// [行, 高さ] の表から、間を比例で補って値を求める。from は探す側の列
function interpolate(points, value, from) {
  const to = 1 - from;
  let index = 0;
  while (index < points.length - 1 && points[index + 1][from] <= value) index++;
  const [a, b] = [points[index], points[index + 1]];
  if (!b || value <= a[from]) return a[to];
  return a[to] + ((b[to] - a[to]) * (value - a[from])) / (b[from] - a[from]);
}

// 差分を描き、今の本文にある行の [行, 要素] を返す。本文は HTML として扱わない
function drawDiff(node, before, after) {
  const rows = LineDiff.compare(before, after);
  const span = (className, text) => {
    const part = document.createElement('span');
    part.className = className;
    part.textContent = text;
    return part;
  };
  const count = (type) => rows.filter((row) => row.type === type).length;
  const [added, removed] = [count('add'), count('del')];
  const summary = document.createElement('p');
  summary.className = 'diff-summary';
  summary.textContent = added || removed ? `+${added} −${removed}` : '変更はありません';

  const places = [];
  const nodes = rows.map(({ type, oldLine, newLine, text, mark }) => {
    const row = document.createElement('div');
    row.className = `diff-row is-${type}`;
    const body = span('diff-text', mark ? '' : text);
    if (mark) body.append(text.slice(0, mark[0]), span('diff-mark', text.slice(...mark)), text.slice(mark[1]));
    row.append(
      span('diff-line', oldLine === null ? '' : oldLine + 1),
      span('diff-line', newLine === null ? '' : newLine + 1),
      span('diff-sign', { add: '+', del: '−', same: '' }[type]),
      body,
    );
    if (newLine !== null) places.push([newLine, row]);
    return row;
  });
  node.replaceChildren(summary, ...nodes);
  return places;
}

function markdownEditor({ editor, source, lines, preview, divider, guide, toggle, diffToggle, drawPreview, savedText }) {
  let shownLines = [];
  let guideTimer = null;
  let composing = false;
  let guideIssue = null;
  let blocks = null;
  let blocksText = null;
  let following = null; // 次の描画で合わせるもの
  let comparing = false; // プレビューの欄に差分を出しているか
  let diffPlaces = [];
  let headingLines = []; // 目次の見出しが、それぞれ何行目か

  const syncLines = () => {
    lines.style.width = `${source.clientWidth}px`; // スクロールバーの分を除く
    lines.style.transform = `translateY(${-source.scrollTop}px)`;
  };

  const renderLines = () => {
    const next = source.value.split('\n');
    const prev = shownLines;
    const shorter = Math.min(prev.length, next.length);
    let head = 0;
    while (head < shorter && prev[head] === next[head]) head++;
    let tail = 0;
    while (tail < shorter - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;

    const rows = [...lines.children].slice(head, prev.length - tail);
    const after = lines.children[prev.length - tail] || null;
    const added = document.createDocumentFragment();
    next.slice(head, next.length - tail).forEach((line, index) => {
      const row = rows[index] || document.createElement('div');
      row.textContent = line || '\u200b'; // 空行にも1行分の高さを持たせる
      if (!rows[index]) added.append(row);
    });
    rows.slice(next.length - tail - head).forEach((row) => row.remove());
    lines.insertBefore(added, after);
    shownLines = next;
    syncLines();
  };

  const markLines = (issues, current) => {
    const rows = lines.children;
    lines.querySelectorAll('.has-issue').forEach((row) => row.classList.remove('has-issue', 'is-current'));
    for (const issue of issues) {
      for (let line = issue.line; line <= (issue.endLine ?? issue.line); line++) {
        rows[line]?.classList.add('has-issue');
        if (issue === current) rows[line]?.classList.add('is-current');
      }
    }
  };

  // 行が見えていなければ、見える所までスクロールする
  const showLine = (line) => {
    const row = lines.children[line];
    if (!row) return;
    const top = row.offsetTop;
    if (top < source.scrollTop || top + row.offsetHeight > source.scrollTop + source.clientHeight) {
      source.scrollTop = top - source.clientHeight / 3;
    }
  };

  const goToLine = (line) => {
    if (!lines.children[line]) return;
    const end = shownLines.slice(0, line + 1).join('\n').length;
    source.focus();
    source.setSelectionRange(end, end);
    showLine(line);
  };

  // 今の本文の markdownBlocks()。本文が変わったときだけ解析する
  const currentBlocks = () => {
    if (blocksText !== source.value) {
      blocksText = source.value;
      blocks = markdownBlocks(blocksText);
    }
    return blocks;
  };

  const updateOutline = () => {
    const headings = (currentBlocks() || [])
      .filter(({ token }) => token.type === 'heading')
      .map(({ start, token }) => ({ line: start, level: token.depth, text: headingText(token.text) }))
      .filter(({ text }) => text);
    headingLines = headings.map(({ line }) => line);
    renderOutline(source, headings.map(({ level, text }, index) => ({
      level,
      text,
      go: () => {
        goToLine(headingLines[index]);
        source.scrollTop = lines.children[headingLines[index]].offsetTop - HEADING_GAP;
      },
    })));
  };

  const updateGuide = () => {
    clearTimeout(guideTimer);
    if (composing || guide.hidden) return;
    const { issues, current, message } = MarkdownGuide.describe(source.value, source.selectionStart);
    guideIssue = current;
    guide.textContent = message;
    guide.title = message;
    guide.disabled = !current;
    guide.classList.toggle('is-warning', Boolean(current));
    markLines(issues, current);
  };

  const scheduleGuide = () => {
    clearTimeout(guideTimer);
    guideTimer = setTimeout(updateGuide, GUIDE_DELAY);
  };

  // 行と高さの表。上下の余白は、行 -1 から 0 まで・最後の行の次の1行分として扱う
  const sourcePoints = () => {
    const rows = [...lines.children];
    const last = rows[rows.length - 1];
    return [
      [-1, 0],
      ...rows.map((row, line) => [line, row.offsetTop]),
      [rows.length, last.offsetTop + last.offsetHeight],
      [rows.length + 1, source.scrollHeight],
    ];
  };

  // 写真が後から届いて高さが変わるので、位置は毎回読む
  const previewPoints = () => {
    const top = preview.getBoundingClientRect().top - preview.scrollTop;
    if (comparing) {
      const middle = diffPlaces.flatMap(([line, node]) => {
        const box = node.getBoundingClientRect();
        return [[line, box.top - top], [line + 1, box.bottom - top]];
      });
      return [[-1, 0], ...middle, [shownLines.length + 1, preview.scrollHeight]];
    }
    currentBlocks();
    const nodes = [...preview.children];
    // HTML を書いたときなど、原文と1対1にならなければ全体の比率で合わせる
    const middle = blocks?.length === nodes.length ? blocks.flatMap(({ start, end }, index) => {
      const box = nodes[index].getBoundingClientRect();
      return [[start, box.top - top], [end, box.bottom - top]];
    }) : [];
    return [[-1, 0], ...middle, [shownLines.length + 1, preview.scrollHeight]];
  };

  // 入力欄で見ている所。上端では上端、下端では下端がそろうように、基準の高さをずらしていく
  const viewedPlace = () => {
    const room = source.scrollHeight - source.clientHeight;
    const ratio = room > 0 ? Math.min(1, Math.max(0, source.scrollTop / room)) : 0;
    return { line: interpolate(sourcePoints(), source.scrollTop + ratio * source.clientHeight, 1), ratio };
  };

  // カーソルのある所。範囲を選んでいるときや、入力欄の見えている範囲の外にあるときは null
  const caretPlace = () => {
    const { selectionStart: caret, selectionEnd, value } = source;
    if (caret !== selectionEnd) return null;
    const before = value.slice(0, caret).split('\n');
    const line = before.length - 1;
    const row = lines.children[line];
    if (!row) return null;
    const top = row.offsetTop - source.scrollTop;
    if (top >= source.clientHeight || top + row.offsetHeight <= 0) return null;
    const part = shownLines[line] ? before[line].length / shownLines[line].length : 0;
    return { line: line + part, y: top + part * row.offsetHeight };
  };

  const showPlaces = (viewed, caret) => {
    const height = preview.clientHeight;
    if (!height || !(viewed || caret)) return;
    const points = previewPoints();
    if (viewed) preview.scrollTop = interpolate(points, viewed.line, 0) - viewed.ratio * height;
    if (!caret) return;
    const y = interpolate(points, caret.line, 0);
    if (y >= preview.scrollTop && y + CARET_ROOM <= preview.scrollTop + height) return;
    preview.scrollTop = y - Math.max(0, Math.min(caret.y, height - CARET_ROOM));
  };

  // 続けて呼ばれても、1回の描画につき1度だけ動かす
  const followPreview = ({ viewed = false, caret = false }) => {
    if (!following) {
      requestAnimationFrame(() => {
        const wanted = following;
        following = null;
        if (!source.clientHeight || !preview.clientHeight) return;
        showPlaces(wanted.viewed && viewedPlace(), wanted.caret && caretPlace());
      });
    }
    following = { viewed: viewed || Boolean(following?.viewed), caret: caret || Boolean(following?.caret) };
  };

  const draw = () => {
    if (comparing) diffPlaces = drawDiff(preview, savedText(), source.value);
    else drawPreview(preview, source.value);
  };

  const setComparing = (on) => {
    comparing = on;
    diffPlaces = [];
    preview.classList.toggle('is-diff', on);
    diffToggle.setAttribute('aria-pressed', String(on));
  };

  // 入力欄に戻すと、差分も終わる
  const setPreview = (show) => {
    if (!show) setComparing(false);
    editor.classList.toggle('show-preview', show);
    toggle.textContent = show ? '書く' : 'プレビュー';
    toggle.setAttribute('aria-pressed', String(show));
  };

  const setDragging = (on) => {
    divider.classList.toggle('dragging', on);
    editor.classList.toggle('dragging', on);
  };

  source.addEventListener('keydown', markdownKeys);
  source.addEventListener('input', () => {
    draw();
    renderLines();
    updateOutline();
    scheduleGuide();
    followPreview({ caret: true });
  });
  source.addEventListener('scroll', () => {
    syncLines();
    followPreview({ viewed: true });
  });
  source.addEventListener('compositionstart', () => { composing = true; });
  source.addEventListener('compositionend', () => {
    composing = false;
    scheduleGuide();
  });
  new ResizeObserver(syncLines).observe(source);

  guide.addEventListener('click', () => {
    if (guideIssue) goToLine(guideIssue.line);
  });
  toggle.addEventListener('click', () => {
    const show = !editor.classList.contains('show-preview');
    // 切り替えると入力欄の高さがなくなるので、先に位置を読む
    const places = show && [viewedPlace(), caretPlace()];
    setPreview(show);
    if (show) {
      showPlaces(...places);
      return;
    }
    draw();
    syncLines();
    source.focus();
  });
  diffToggle.addEventListener('mousedown', (event) => event.preventDefault()); // 押しても入力欄のカーソルを残す
  diffToggle.addEventListener('click', () => {
    // 狭い画面では入力欄が隠れるので、先に位置を読む
    const places = source.clientHeight ? [viewedPlace(), caretPlace()] : [];
    setComparing(!comparing);
    setPreview(true);
    draw();
    showPlaces(...places);
  });

  divider.addEventListener('pointerdown', (event) => {
    divider.setPointerCapture(event.pointerId);
    setDragging(true);
  });
  divider.addEventListener('pointermove', (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const box = editor.getBoundingClientRect();
    setSplit(((event.clientX - box.left) / box.width) * 100);
  });
  divider.addEventListener('pointerup', () => setDragging(false));
  divider.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') setSplit(currentSplit() - 2);
    if (event.key === 'ArrowRight') setSplit(currentSplit() + 2);
  });

  setPreview(false);
  const api = {
    setPreview,
    updateGuide,
    showLine,
    caretMoved() {
      scheduleGuide();
      followPreview({ caret: true });
    },
    // 入力欄の内容を、プレビュー・行番号・目次・ガイドに反映する
    refresh() {
      draw();
      renderLines();
      updateOutline();
      updateGuide();
      followPreview({ viewed: true });
    },
    // 画面に残った内容を消す
    clear() {
      clearTimeout(guideTimer);
      guideIssue = null;
      blocks = null;
      blocksText = null;
      setComparing(false);
      source.value = '';
      preview.replaceChildren();
      guide.textContent = '';
      guide.title = '';
      renderLines();
    },
  };
  markdownEditors.set(source, api);
  return api;
}

document.addEventListener('selectionchange', () => markdownEditors.get(document.activeElement)?.caretMoved());

const noteEditor = markdownEditor({
  editor: $('editor'),
  source: $('source'),
  lines: $('source-lines'),
  preview: $('preview'),
  divider: $('divider'),
  guide: $('guide'),
  toggle: $('preview-toggle'),
  diffToggle: $('diff-toggle'),
  savedText: () => activeTab()?.saved ?? '',
  drawPreview: (node, text) => {
    node.innerHTML = renderMarkdown(text);
    addCopyButtons(node);
  },
});

/* 編集中の左の欄。広い画面でマークダウンを編集している間、上に目次、下に記法を出したままにする */
const wideScreen = window.matchMedia('(min-width: 1200px)');
let sideOn = load(SIDE_KEY) !== '0';

const editingMarkdown = () => (itemsActive ? Boolean(window.isItemMarkdownEdit?.()) : !karaokeActive && activeTab()?.mode === 'edit');
const canShowSide = () => wideScreen.matches && editingMarkdown();

let outline = { source: null, key: '[]' }; // 目次に出している入力欄と、その見出し

function renderSide() {
  const show = canShowSide();
  $('md-side').hidden = !(show && sideOn);
  $('edit-toc').hidden = !(show && outline.key !== '[]');
  $('edit-side').hidden = $('md-side').hidden && $('edit-toc').hidden;
}

// 編集中の目次。見出しが変わったときだけ作り直し、目次のスクロールを保つ
function renderOutline(source, headings) {
  const key = JSON.stringify(headings.map(({ level, text }) => [level, text]));
  if (outline.source === source && outline.key === key) return;
  outline = { source, key };
  $('edit-toc-tree').replaceChildren(headingTree(headings));
  renderSide();
}

function toggleSide() {
  sideOn = !sideOn;
  store(SIDE_KEY, sideOn ? null : '0');
  renderSide();
}

function openCheatsheet() {
  if (document.querySelector('dialog[open]')) return;
  closeMenus();
  $('cheatsheet').showModal();
}

function toggleCheatsheet() {
  if ($('cheatsheet').open) $('cheatsheet').close();
  else if (document.querySelector('dialog[open]')) return;
  else if (canShowSide()) toggleSide();
  else openCheatsheet();
}

wideScreen.addEventListener('change', renderSide);
$('md-side-close').addEventListener('click', toggleSide);
$('md-side-all').addEventListener('click', openCheatsheet);

$('cheatsheet-close').addEventListener('click', toggleCheatsheet);
$('cheatsheet').addEventListener('click', (event) => {
  if (event.target === $('cheatsheet')) $('cheatsheet').close();
});

/* ハングル入力（組み立ては hangul.js） */
let hangulOn = load(HANGUL_KEY) === '1';
let composition = null; // { textarea, start, text, composer }

const canTypeHangul = () => $('delete-dialog').open || activeDoc()?.mode === 'edit' || (itemsActive && Boolean(window.isItemMarkdownEdit?.()));

function renderHangul() {
  const label = `ハングル入力：${hangulOn ? 'オン' : 'オフ'}（F1 で切り替え）`;
  document.querySelectorAll('.hangul-toggle').forEach((button) => {
    button.hidden = !canTypeHangul();
    button.textContent = hangulOn ? 'ㅎ' : 'A';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(hangulOn));
  });
}

function toggleHangul() {
  if (!canTypeHangul()) return;
  composition = null;
  hangulOn = !hangulOn;
  store(HANGUL_KEY, hangulOn ? '1' : null);
  renderHangul();
}

// 組み立て中の文字がカーソルの直前にそのまま残っているときだけ続ける（クリックや元に戻す操作の後は新しく始める）
function currentComposition(textarea) {
  if (composition?.textarea !== textarea) return null;
  const { start, text } = composition;
  const end = start + text.length;
  const intact = textarea.selectionStart === end && textarea.selectionEnd === end && textarea.value.slice(start, end) === text;
  return intact ? composition : null;
}

function typeHangul(event) {
  // OS の IME が処理するキーには触れない
  if (!hangulOn || event.isComposing || event.keyCode === 229) return;
  if (['Shift', 'CapsLock'].includes(event.key)) return;

  const textarea = event.target;
  const active = currentComposition(textarea);
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  composition = null;

  if (plain && active && event.key === 'Backspace') {
    event.preventDefault();
    const text = active.composer.back();
    replaceText(textarea, active.start, active.start + active.text.length, text);
    if (text) composition = { ...active, text };
    return;
  }

  const key = plain && Hangul.keyFromCode(event.code, event.shiftKey);
  if (!key) return;
  event.preventDefault();
  const composer = active?.composer || new Hangul.Composer();
  const start = active ? active.start : textarea.selectionStart;
  const end = active ? start + active.text.length : textarea.selectionEnd;
  const { committed, composing: text } = composer.feed(key);
  replaceText(textarea, start, end, committed + text);
  composition = { textarea, start: start + committed.length, text, composer };
}

function enableHangul(textarea) {
  textarea.addEventListener('keydown', typeHangul);
  textarea.addEventListener('pointerdown', () => { composition = null; });
  textarea.addEventListener('blur', () => { composition = null; });
  textarea.addEventListener('input', (event) => {
    // 元に戻すと直前の文字が選択されたままになり、続けて打つと消えてしまうので選択を解除する
    if (hangulOn && event.inputType?.startsWith('history')) textarea.setSelectionRange(textarea.selectionEnd, textarea.selectionEnd);
  });
}
[$('source'), $('karaoke-source'), ...deleteInputs()].forEach(enableHangul);

function wireHangulButton(button) {
  button.addEventListener('pointerdown', (event) => event.preventDefault());
  button.addEventListener('mousedown', (event) => event.preventDefault()); // 入力欄のフォーカスを保つ
  button.addEventListener('click', toggleHangul);
}
document.querySelectorAll('.hangul-toggle').forEach(wireHangulButton);

/* 検索 */
let searchItems = [];
let searchIndex = 0;

const SEARCH_LIMIT = 20; // 種類ごとに出す件数
const splitWords = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);
const hasWords = (text, words) => words.every((word) => text.toLowerCase().includes(word));

function appendHighlighted(el, text, words) {
  const lower = text.toLowerCase();
  let from = 0;
  while (from < text.length) {
    let at = -1;
    let size = 0;
    for (const word of words) {
      const found = lower.indexOf(word, from);
      if (found !== -1 && (at === -1 || found < at || (found === at && word.length > size))) [at, size] = [found, word.length];
    }
    if (at === -1) break;
    const mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + size);
    el.append(text.slice(from, at), mark);
    from = at + size;
  }
  el.append(text.slice(from));
}

// 検索語が入っている行を、一致した所が見えるように切り出す
function snippetFor(content, words) {
  if (!words.length) return '';
  const lines = content.split('\n');
  const line = lines.find((text) => hasWords(text, words)) ?? lines.find((text) => words.some((word) => text.toLowerCase().includes(word)));
  const text = (line ?? '').trim();
  const at = Math.min(...words.map((word) => text.toLowerCase().indexOf(word)).filter((index) => index >= 0));
  return at > 40 && at < Infinity ? `…${text.slice(at - 30)}` : text;
}

function searchDocs(title, docs, words) {
  const rows = docs
    .filter(({ doc, name }) => hasWords(`${name}\n${doc.content}`, words))
    .map(({ doc, name }) => ({ key: doc.key ?? 'karaoke', title: name, snippet: snippetFor(doc.content, words), open: () => openSearchDoc(doc) }));
  return { title, rows };
}

async function openSearchDoc(doc) {
  if (doc === activeDoc() || !(await canLeave())) return;
  if (doc === karaoke) selectKaraoke();
  else selectTab(doc.key);
}

// 種類ごとの結果。今見ているメニューのものを先に出す
function searchGroups(words) {
  const groups = {
    memo: [searchDocs('📝 メモ', [...tabs].reverse().map((tab) => ({ doc: tab, name: tabTitle(tab.content) })), words)],
    home: words.length ? window.searchHome?.(words) || [] : [],
    fun: [searchDocs('🎮 エンタメ', [{ doc: karaoke, name: '🎤 노래방' }], words), ...(words.length ? window.searchRecipes?.(words) || [] : [])],
  };
  const menu = activeMenu();
  return [menu, ...Object.keys(groups).filter((name) => name !== menu)].flatMap((name) => groups[name]);
}

function searchLine(className, text) {
  const li = document.createElement('li');
  li.className = className;
  li.setAttribute('role', 'presentation');
  li.textContent = text;
  return li;
}

function searchRow(row, index, words) {
  const li = document.createElement('li');
  li.setAttribute('role', 'option');
  if (row.thumb) {
    li.className = 'has-thumb';
    li.append(row.thumb());
  }
  const part = (className, text) => {
    const span = document.createElement('span');
    span.className = className;
    appendHighlighted(span, text, words);
    li.append(span);
  };
  part('title', row.title);
  if (row.side) part('side', row.side);
  if (row.snippet) part('snippet', row.snippet);
  li.addEventListener('click', () => chooseSearch(index));
  li.addEventListener('mousemove', () => {
    if (searchIndex === index) return;
    searchIndex = index;
    updateSearchSelection();
  });
  return li;
}

function renderSearch() {
  const words = splitWords($('search-input').value);
  const list = $('search-results');
  list.replaceChildren();
  searchItems = [];
  for (const { title, rows, note } of searchGroups(words)) {
    if (!rows.length && !note) continue;
    list.append(searchLine('group', title));
    const shown = words.length ? rows.slice(0, SEARCH_LIMIT) : rows;
    for (const row of shown) list.append(searchRow(row, searchItems.push(row) - 1, words));
    if (shown.length < rows.length) list.append(searchLine('note', `ほか${rows.length - shown.length}件。ことばを足すと絞り込めます`));
    if (note) list.append(searchLine('note', note));
  }
  if (!list.childElementCount) list.append(searchLine('note', '見つかりませんでした'));
  searchIndex = Math.min(searchIndex, Math.max(searchItems.length - 1, 0));
  updateSearchSelection();
}

// 「家」のデータが届いたら、選んでいる行を変えずに結果を足す
function refreshSearch() {
  if (!$('search-dialog').open) return;
  const key = searchItems[searchIndex]?.key;
  const top = $('search-results').scrollTop;
  renderSearch();
  const index = searchItems.findIndex((row) => row.key === key);
  if (index > 0) {
    searchIndex = index;
    updateSearchSelection();
  }
  $('search-results').scrollTop = top;
}

function updateSearchSelection() {
  $('search-results').querySelectorAll('[role="option"]').forEach((li, index) => {
    li.setAttribute('aria-selected', String(index === searchIndex));
    if (index === searchIndex) li.scrollIntoView({ block: 'nearest' });
  });
}

function chooseSearch(index) {
  const row = searchItems[index];
  if (!row) return;
  $('search-dialog').close();
  row.open();
}

let searchLoaded = false; // この検索で「家」のデータを読み始めた

function openSearch() {
  closeMenus();
  $('search-input').value = '';
  searchIndex = 0;
  searchLoaded = false;
  $('search-dialog').showModal();
  renderSearch();
  $('search-results').scrollTop = 0;
  $('search-input').focus();
}

$('open-search').addEventListener('click', openSearch);
$('search-input').addEventListener('input', () => {
  searchIndex = 0;
  if (!searchLoaded && $('search-input').value.trim()) {
    searchLoaded = true;
    window.loadHome?.();
  }
  renderSearch();
  $('search-results').scrollTop = 0;
});
$('search-input').addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!searchItems.length) return;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    searchIndex = (searchIndex + step + searchItems.length) % searchItems.length;
    updateSearchSelection();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    chooseSearch(searchIndex);
  }
});
$('search-dialog').addEventListener('click', (event) => {
  if (event.target === $('search-dialog')) $('search-dialog').close();
});

/* 認証 */
// 画面上の判定は案内用。実際のデータ保護は DB の RLS（is_allowed()）で行う。
async function isAllowed() {
  const { data, error } = await db.rpc('is_allowed');
  if (error) throw error;
  return data === true;
}

// ログアウト後、隠れた画面にメモの内容を残さない
function clearScreen() {
  composition = null;
  searchItems = [];
  noteEditor.clear();
  renderOutline(null, []);
  for (const id of ['karaoke-source', 'search-input']) $(id).value = '';
  for (const id of ['viewer', 'toc-tree', 'toc-menu-tree', 'karaoke-links', 'search-results', 'confirm-message']) $(id).replaceChildren();
  if ($('search-dialog').open) $('search-dialog').close();
  resetDeleteDialog();
  renderTabs();
}

function showLogin(message = '') {
  tabs = [];
  activeKey = null;
  karaokeActive = false;
  itemsActive = false;
  window.resetItems?.();
  karaoke = newDoc();
  clearScreen();
  $('loading').hidden = true;
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
}

async function enter() {
  if (!(await isAllowed())) {
    await db.auth.signOut();
    showLogin('このアカウントには利用権限がありません。');
    return;
  }
  await showApp();
}

async function showApp() {
  $('login').hidden = true;
  $('loading').hidden = false;
  $('app').hidden = true;
  try {
    await loadNotes();
  } catch (error) {
    render();
    toast(`メモを読み込めませんでした: ${error.message}`, { error: true });
  }
  $('loading').hidden = true;
  $('app').hidden = false;
  scrollActiveTab(); // 隠れている間はスクロールできない
  focusEditor();
  loadNotices(); // items.js
  loadBackupState(); // backup.js
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  const { error } = await db.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) $('login-error').textContent = `ログインできませんでした: ${error.message}`;
});

$('logout').addEventListener('click', async () => {
  closeMenus();
  if (!(await canLeave())) return;
  await db.auth.signOut();
  showLogin();
});

/* エディタ */
$('add-tab').addEventListener('click', async () => { if (await canLeave()) addTab(); });
$('empty-add').addEventListener('click', addTab);
async function openKaraoke() {
  if (activeDoc() !== karaoke && await canLeave()) selectKaraoke();
}
$('karaoke-tab').addEventListener('click', openKaraoke);
$('menu-fun').addEventListener('click', () => {
  if (activeMenu() === 'fun') return;
  if (funPage === 'recipes') window.selectRecipes?.();
  else openKaraoke();
});
$('menu-memo').addEventListener('click', async () => { if (activeMenu() !== 'memo' && await canLeave()) selectTab(activeKey); });
$('edit').addEventListener('click', startEdit);
$('karaoke-edit').addEventListener('click', startEdit);
$('save').addEventListener('click', finishEdit);
$('karaoke-save').addEventListener('click', finishEdit);
$('cancel').addEventListener('click', cancelEdit);
$('karaoke-cancel').addEventListener('click', cancelEdit);
$('delete').addEventListener('click', deleteTab);
$('download').addEventListener('click', downloadTab);

$('source').addEventListener('input', () => {
  const tab = activeTab();
  if (!tab) return;
  tab.content = $('source').value;
  renderTabs();
  renderStatus();
});

$('karaoke-source').addEventListener('input', () => {
  karaoke.content = $('karaoke-source').value;
  renderTabs();
  renderStatus();
});

document.addEventListener('click', (event) => {
  document.querySelectorAll('details.menu[open]').forEach((menu) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
});

const IS_APPLE = /^(Mac|iP)/.test(navigator.platform);

document.addEventListener('keydown', (event) => {
  if ($('app').hidden) return;
  const mod = event.ctrlKey || event.metaKey;
  // Alt+←/→ でブラウザの「戻る・進む」が働き、アプリから出てしまうのを防ぐ。Mac・iPad では単語ごとの移動なので止めない
  if (!IS_APPLE && event.altKey && !mod && !event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) event.preventDefault();
  if (event.isComposing) return;
  // 配列によって「/」の位置が違うので、文字と物理キーの両方を見る
  if (mod && !event.altKey && (event.key === '/' || (event.code === 'Slash' && !event.shiftKey))) {
    event.preventDefault();
    if (!event.repeat) toggleCheatsheet();
    return;
  }
  if (event.key === 'F1') {
    event.preventDefault(); // ブラウザのヘルプを開かない
    if (!event.repeat && ($('delete-dialog').open || !document.querySelector('dialog[open]'))) toggleHangul();
    return;
  }
  const key = event.key.toLowerCase();
  if (savingDialog.open && (key === 'escape' || (mod && ['s', 'k', 'e'].includes(key)))) event.preventDefault(); // 連打でブラウザの機能を動かさない
  if (document.querySelector('dialog[open]')) return;
  if (mod && key === 's') {
    event.preventDefault();
    if (itemsActive) saveItemEdit();
    else finishEdit();
  } else if (mod && key === 'k') {
    event.preventDefault();
    openSearch();
  } else if (mod && key === 'e') {
    event.preventDefault();
    startEdit();
  } else if (event.key === 'Escape') {
    if (document.querySelector('details.menu[open]')) closeMenus();
    else if (!event.repeat) cancelEdit();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (hasUnsaved() || itemEditDirty()) event.preventDefault();
});

/* 分割線 */
function setSplit(percent, remember = true) {
  const value = Math.min(85, Math.max(15, percent));
  document.documentElement.style.setProperty('--split', `${value}%`);
  if (remember) store(SPLIT_KEY, String(value));
}

function currentSplit() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--split'));
}

/* 画面の高さ：スマホのキーボードが開いたら、見えている範囲に合わせる（保存ボタンを画面の外に出さない） */
const viewport = window.visualViewport;
const KEYBOARD_MIN = 150;

function fitViewport() {
  if (viewport.scale > 1.01) return; // 指で拡大している間は動かさない
  const root = document.documentElement;
  root.style.setProperty('--app-height', `${viewport.height}px`);
  root.style.setProperty('--app-top', `${viewport.offsetTop}px`);
  const typing = document.activeElement?.matches('#source, #karaoke-source, .item-form *, .plan-edit input');
  root.classList.toggle('typing', Boolean(typing) && root.clientHeight - viewport.height > KEYBOARD_MIN);
}

if (viewport) {
  viewport.addEventListener('resize', fitViewport);
  viewport.addEventListener('scroll', fitViewport);
  fitViewport();
}

/* 起動 */
async function start() {
  const saved = parseFloat(load(SPLIT_KEY));
  if (saved) setSplit(saved, false);

  // OAuth から戻ったときのエラー（?error=...）を表示し、URL から消す
  const params = new URLSearchParams(location.search);
  const authError = params.get('error_code') || params.get('error');
  if (authError) {
    history.replaceState(null, '', location.pathname);
    showLogin(authError === 'signup_disabled'
      ? 'このアカウントには利用権限がありません。'
      : `ログインできませんでした: ${params.get('error_description') || authError}`);
    return;
  }

  try {
    const { data, error } = await db.auth.getSession();
    if (error) throw error;
    if (data.session) await enter();
    else showLogin();
  } catch (error) {
    $('loading').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = `ログイン状態を確認できませんでした: ${error.message}`;
  }
}

purgeNoteData();
start();
