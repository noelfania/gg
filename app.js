const { supabaseUrl, supabaseKey, ownerEmail, passwordPrefix } = window.MEMO_CONFIG;
const db = window.supabase.createClient(supabaseUrl, supabaseKey);

const $ = (id) => document.getElementById(id);
const SPLIT_KEY = 'memo.split';
const LAST_KEY = 'memo.last';
const DRAFT_PREFIX = 'memo.draft.';
const KARAOKE_DRAFT = 'karaoke';
const AUTOSAVE_DELAY = 1500;
// Keep the karaoke list in the existing notes table without showing it as a regular note.
const KARAOKE_PREFIX = '<!-- mmm:karaoke -->\n';
const EXTERNAL_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3M11 4h5v5M16 4l-7 7"/></svg>';

let nextKey = 1;
let tabs = [];
let activeKey = null;
let karaokeActive = false;
let karaoke = newDoc({ draftId: KARAOKE_DRAFT });

marked.setOptions({ gfm: true, breaks: true });

/* ドキュメント（メモ・노래방共通） */
function newDoc(fields = {}) {
  return {
    key: nextKey++,
    noteId: null,
    draftId: null,
    content: '',
    saved: '',
    mode: 'view', // 'edit' | 'view'
    savedAt: null,
    saving: false,
    pending: false,
    finishPending: false,
    timer: null,
    error: '',
    ...fields,
  };
}

function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text));
}

function activeTab() {
  return tabs.find((tab) => tab.key === activeKey) || null;
}

function activeDoc() {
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

function newDraftId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function writeDraft(doc) {
  if (!isDirty(doc)) {
    clearDraft(doc);
    return;
  }
  doc.draftId ||= doc.noteId || newDraftId();
  store(DRAFT_PREFIX + doc.draftId, JSON.stringify({ noteId: doc.noteId, content: doc.content }));
}

function clearDraft(doc) {
  if (doc.draftId) store(DRAFT_PREFIX + doc.draftId, null);
}

function restoreDrafts() {
  let keys = [];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(DRAFT_PREFIX));
  } catch {}

  let restored = 0;
  for (const key of keys) {
    const id = key.slice(DRAFT_PREFIX.length);
    let draft = null;
    try {
      draft = JSON.parse(load(key));
    } catch {}
    if (!draft || typeof draft.content !== 'string') {
      store(key, null);
      continue;
    }

    let doc = null;
    if (id === KARAOKE_DRAFT) doc = karaoke;
    else if (draft.noteId) doc = tabs.find((tab) => tab.noteId === draft.noteId);
    else if (draft.content.trim()) {
      doc = newDoc({ draftId: id });
      tabs.push(doc);
    }
    if (!doc || doc.saved === draft.content) {
      store(key, null);
      continue;
    }

    doc.draftId = id;
    doc.content = draft.content;
    doc.mode = 'edit';
    restored++;
  }
  if (restored) toast(`保存されていない変更を${restored}件復元しました。`);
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
function renderTabs() {
  document.querySelectorAll('.note-tab').forEach((el) => el.remove());
  for (const tab of tabs) {
    const button = document.createElement('button');
    const title = tabTitle(tab.content);
    button.type = 'button';
    button.className = 'tab note-tab';
    button.classList.toggle('dirty', isDirty(tab));
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(!karaokeActive && tab.key === activeKey));
    button.textContent = title;
    button.title = title;
    button.addEventListener('click', () => selectTab(tab.key));
    $('tabs').append(button);
  }
  $('karaoke-tab').setAttribute('aria-selected', String(karaokeActive));
  $('karaoke-tab').classList.toggle('dirty', isDirty(karaoke));
}

function scrollActiveTab() {
  document.querySelector('#tabs [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderViewer(tab) {
  $('viewer').innerHTML = renderMarkdown(tab.content);
  $('viewer').querySelectorAll('li input[type="checkbox"]').forEach((box, index) => {
    box.disabled = false;
    box.dataset.task = String(index);
    box.setAttribute('aria-label', 'チェック');
  });
}

function renderNote() {
  const tab = karaokeActive ? null : activeTab();
  $('note').hidden = !tab;
  $('empty').hidden = karaokeActive || Boolean(tab);
  if (!tab) return;

  const editing = tab.mode === 'edit';
  $('save').hidden = !editing;
  $('edit').hidden = editing;
  $('editor').hidden = !editing;
  $('viewer').hidden = editing;

  if (editing) {
    if ($('source').value !== tab.content) $('source').value = tab.content;
    $('preview').innerHTML = renderMarkdown(tab.content);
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
  $('karaoke').hidden = !karaokeActive;
  if (!karaokeActive) return;

  const editing = karaoke.mode === 'edit';
  $('karaoke-save').hidden = !editing;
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
  renderStatus();
}

function focusEditor() {
  const doc = activeDoc();
  if (doc?.mode === 'edit') (karaokeActive ? $('karaoke-source') : $('source')).focus();
}

function selectTab(key) {
  karaokeActive = false;
  activeKey = key;
  store(LAST_KEY, activeTab()?.noteId || null);
  render();
  scrollActiveTab();
  focusEditor();
}

function selectKaraoke() {
  karaokeActive = true;
  store(LAST_KEY, 'karaoke');
  render();
  scrollActiveTab();
  focusEditor();
}

function addTab() {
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
  clearTimeout(tab.timer);
  clearDraft(tab);
  tabs.splice(index, 1);
  const neighbor = tabs[index] || tabs[index - 1];
  activeKey = neighbor ? neighbor.key : null;
  render();
}

function startEdit() {
  const doc = activeDoc();
  if (!doc || doc.mode === 'edit') return;
  doc.mode = 'edit';
  render();
  focusEditor();
}

function finishEdit() {
  const doc = activeDoc();
  if (doc?.mode === 'edit') saveDoc(doc, { finish: true });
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
    draftId: KARAOKE_DRAFT,
    content: karaokeText,
    saved: karaokeText,
    savedAt: karaokeNote ? new Date(karaokeNote.updated_at) : null,
  });
  tabs = data.filter((note) => !note.content.startsWith(KARAOKE_PREFIX)).map((note) => newDoc({
    noteId: note.id,
    draftId: note.id,
    content: note.content,
    saved: note.content,
    savedAt: new Date(note.updated_at),
  }));
  restoreDrafts();

  const last = load(LAST_KEY);
  karaokeActive = last === 'karaoke';
  activeKey = (tabs.find((tab) => tab.noteId === last) || tabs[tabs.length - 1])?.key ?? null;
  render();
  scrollActiveTab();
}

function persist(doc, content) {
  const body = doc === karaoke ? KARAOKE_PREFIX + content : content;
  const query = doc.noteId
    ? db.from('notes').update({ content: body, updated_at: new Date().toISOString() }).eq('id', doc.noteId)
    : db.from('notes').insert({ content: body });
  return query.select('id, updated_at').maybeSingle();
}

function scheduleAutosave(doc) {
  clearTimeout(doc.timer);
  doc.timer = setTimeout(() => saveDoc(doc), AUTOSAVE_DELAY);
}

async function saveDoc(doc, { finish = false } = {}) {
  clearTimeout(doc.timer);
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
  doc.saving = true;
  doc.error = '';
  renderStatus();
  const content = doc.content;
  const { data, error } = await persist(doc, content);
  doc.saving = false;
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
  clearDraft(doc);
  if (!isKaraoke) doc.draftId = doc.noteId;
  writeDraft(doc);

  if (doc.pending) {
    const nextFinish = doc.finishPending || finish;
    doc.pending = false;
    doc.finishPending = false;
    await saveDoc(doc, { finish: nextFinish });
    return;
  }

  if (finish && doc.content === content) {
    doc.mode = 'view';
    if (!isKaraoke) store(LAST_KEY, doc.noteId);
    render();
  } else {
    renderTabs();
    renderStatus();
  }
}

async function deleteTab() {
  closeMenus();
  const tab = activeTab();
  if (!tab) return;

  const untouched = !tab.noteId && !tab.content.trim();
  if (!untouched && !(await confirmDialog(`「${tabTitle(tab.content)}」を削除しますか？`, { ok: '削除', danger: true }))) return;

  clearTimeout(tab.timer);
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

function downloadTab() {
  closeMenus();
  const tab = activeTab();
  if (!tab) return;
  const name = tabTitle(tab.content).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'memo';
  const url = URL.createObjectURL(new Blob([tab.content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

$('viewer').addEventListener('click', (event) => {
  const box = event.target.closest('input[type="checkbox"][data-task]');
  const tab = activeTab();
  if (!box || !tab) return;
  const next = toggleTask(tab.content, Number(box.dataset.task));
  if (next == null) {
    event.preventDefault();
    return;
  }
  tab.content = next;
  writeDraft(tab);
  saveDoc(tab);
  renderTabs();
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
  const [lineStart, lineEnd] = lineBounds(value, start);
  const isList = Boolean(value.slice(lineStart, lineEnd).match(LIST_RE)[3]);

  if (!outdent && !multi && !isList) {
    replaceText(textarea, start, end, '  ');
    return;
  }

  const blockEnd = lineBounds(value, end > start && value[end - 1] === '\n' ? end - 1 : end)[1];
  const block = value.slice(lineStart, blockEnd);
  const lines = block.split('\n');
  const changed = lines.map((line) => (outdent ? line.replace(/^( {1,2}|\t)/, '') : `  ${line}`));
  const replaced = changed.join('\n');
  if (replaced === block) return;

  if (multi) {
    replaceText(textarea, lineStart, blockEnd, replaced, lineStart, lineStart + replaced.length);
  } else {
    const delta = changed[0].length - lines[0].length;
    replaceText(textarea, lineStart, blockEnd, replaced, Math.max(lineStart, start + delta), Math.max(lineStart, end + delta));
  }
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

$('source').addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  const mod = event.ctrlKey || event.metaKey;
  if (event.key === 'Tab' && !mod && !event.altKey) {
    event.preventDefault();
    indentLines(event.target, event.shiftKey);
  } else if (event.key === 'Enter' && !event.shiftKey && !mod && !event.altKey) {
    if (continueList(event.target)) event.preventDefault();
  } else if (mod && !event.shiftKey && !event.altKey && ['b', 'i'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    toggleWrap(event.target, event.key.toLowerCase() === 'b' ? '**' : '_');
  }
});

/* 検索 */
let searchItems = [];
let searchIndex = 0;

function appendHighlighted(el, text, query) {
  if (!query) {
    el.textContent = text;
    return;
  }
  const lower = text.toLowerCase();
  let from = 0;
  let at = lower.indexOf(query);
  while (at !== -1) {
    el.append(text.slice(from, at));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + query.length);
    el.append(mark);
    from = at + query.length;
    at = lower.indexOf(query, from);
  }
  el.append(text.slice(from));
}

function snippetAround(line, query) {
  const text = line.trim();
  const at = text.toLowerCase().indexOf(query);
  return at > 40 ? `…${text.slice(at - 30)}` : text;
}

function renderSearch() {
  const query = $('search-input').value.trim().toLowerCase();
  const docs = [
    { doc: karaoke, title: '🎤 노래방' },
    ...[...tabs].reverse().map((tab) => ({ doc: tab, title: tabTitle(tab.content) })),
  ];

  searchItems = [];
  for (const { doc, title } of docs) {
    if (!query) {
      searchItems.push({ doc, title, snippet: '' });
      continue;
    }
    const line = doc.content.split('\n').find((text) => text.toLowerCase().includes(query));
    if (line || title.toLowerCase().includes(query)) {
      searchItems.push({ doc, title, snippet: line ? snippetAround(line, query) : '' });
    }
  }
  searchIndex = Math.min(searchIndex, Math.max(searchItems.length - 1, 0));

  const list = $('search-results');
  list.replaceChildren();
  if (!searchItems.length) {
    const none = document.createElement('li');
    none.className = 'none';
    none.textContent = '見つかりませんでした';
    list.append(none);
    return;
  }
  searchItems.forEach((item, index) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(index === searchIndex));
    const title = document.createElement('span');
    title.className = 'title';
    appendHighlighted(title, item.title, query);
    li.append(title);
    if (item.snippet) {
      const snippet = document.createElement('span');
      snippet.className = 'snippet';
      appendHighlighted(snippet, item.snippet, query);
      li.append(snippet);
    }
    li.addEventListener('click', () => chooseSearch(index));
    li.addEventListener('mousemove', () => {
      if (searchIndex === index) return;
      searchIndex = index;
      updateSearchSelection();
    });
    list.append(li);
  });
}

function updateSearchSelection() {
  [...$('search-results').children].forEach((li, index) => {
    li.setAttribute('aria-selected', String(index === searchIndex));
    if (index === searchIndex) li.scrollIntoView({ block: 'nearest' });
  });
}

function chooseSearch(index) {
  const item = searchItems[index];
  if (!item) return;
  $('search-dialog').close();
  if (item.doc === karaoke) selectKaraoke();
  else selectTab(item.doc.key);
}

function openSearch() {
  closeMenus();
  $('search-input').value = '';
  searchIndex = 0;
  renderSearch();
  $('search-dialog').showModal();
  $('search-input').focus();
}

$('open-search').addEventListener('click', openSearch);
$('search-input').addEventListener('input', () => {
  searchIndex = 0;
  renderSearch();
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
function signIn(password) {
  return db.auth.signInWithPassword({ email: ownerEmail, password: passwordPrefix + password });
}

function showLogin() {
  tabs = [];
  activeKey = null;
  karaokeActive = false;
  karaoke = newDoc({ draftId: KARAOKE_DRAFT });
  $('loading').hidden = true;
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-password').value = '';
  $('login-password').focus();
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
  focusEditor();
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  const { error } = await signIn($('login-password').value);
  if (error) {
    $('login-error').textContent = error.status === 400 ? 'パスワードが違います。' : `ログインできませんでした: ${error.message}`;
    return;
  }
  await showApp();
});

$('logout').addEventListener('click', async () => {
  closeMenus();
  if (hasUnsaved() && !(await confirmDialog('サーバーに保存されていない変更があります。ログアウトしますか？\n（変更はこのブラウザに一時保存されています）', { ok: 'ログアウト', danger: true }))) return;
  await db.auth.signOut();
  showLogin();
});

$('open-password').addEventListener('click', () => {
  closeMenus();
  $('password-form').reset();
  $('password-error').textContent = '';
  $('password-dialog').showModal();
});

$('password-cancel').addEventListener('click', () => $('password-dialog').close());

$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const next = $('new-password').value;
  if (next !== $('confirm-password').value) {
    $('password-error').textContent = '新しいパスワードが一致しません。';
    return;
  }

  const verified = await signIn($('current-password').value);
  if (verified.error) {
    $('password-error').textContent = '現在のパスワードが違います。';
    return;
  }

  const { error } = await db.auth.updateUser({ password: passwordPrefix + next });
  if (error) {
    $('password-error').textContent = `変更できませんでした: ${error.message}`;
    return;
  }
  $('password-dialog').close();
  toast('パスワードを変更しました。');
});

/* エディタ */
$('add-tab').addEventListener('click', addTab);
$('empty-add').addEventListener('click', addTab);
$('karaoke-tab').addEventListener('click', selectKaraoke);
$('edit').addEventListener('click', startEdit);
$('karaoke-edit').addEventListener('click', startEdit);
$('save').addEventListener('click', finishEdit);
$('karaoke-save').addEventListener('click', finishEdit);
$('delete').addEventListener('click', deleteTab);
$('download').addEventListener('click', downloadTab);

$('source').addEventListener('input', () => {
  const tab = activeTab();
  if (!tab) return;
  tab.content = $('source').value;
  $('preview').innerHTML = renderMarkdown(tab.content);
  writeDraft(tab);
  scheduleAutosave(tab);
  renderTabs();
  renderStatus();
});

$('karaoke-source').addEventListener('input', () => {
  karaoke.content = $('karaoke-source').value;
  writeDraft(karaoke);
  scheduleAutosave(karaoke);
  renderTabs();
  renderStatus();
});

document.addEventListener('click', (event) => {
  document.querySelectorAll('details.menu[open]').forEach((menu) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
});

document.addEventListener('keydown', (event) => {
  if ($('app').hidden || event.isComposing || document.querySelector('dialog[open]')) return;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && key === 's') {
    event.preventDefault();
    finishEdit();
  } else if (mod && key === 'k') {
    event.preventDefault();
    openSearch();
  } else if (mod && key === 'e') {
    event.preventDefault();
    startEdit();
  } else if (event.key === 'Escape') {
    if (document.querySelector('details.menu[open]')) closeMenus();
    else finishEdit();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (hasUnsaved()) event.preventDefault();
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

$('divider').addEventListener('pointerdown', (event) => {
  $('divider').setPointerCapture(event.pointerId);
  $('divider').classList.add('dragging');
  $('editor').classList.add('dragging');
});

$('divider').addEventListener('pointermove', (event) => {
  if (!$('divider').hasPointerCapture(event.pointerId)) return;
  const box = $('editor').getBoundingClientRect();
  setSplit(((event.clientX - box.left) / box.width) * 100);
});

$('divider').addEventListener('pointerup', () => {
  $('divider').classList.remove('dragging');
  $('editor').classList.remove('dragging');
});

$('divider').addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') setSplit(currentSplit() - 2);
  if (event.key === 'ArrowRight') setSplit(currentSplit() + 2);
});

/* 起動 */
async function start() {
  const saved = parseFloat(load(SPLIT_KEY));
  if (saved) setSplit(saved, false);

  try {
    const { data, error } = await db.auth.getSession();
    if (error) throw error;
    if (data.session) await showApp();
    else showLogin();
  } catch (error) {
    $('loading').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = `ログイン状態を確認できませんでした: ${error.message}`;
  }
}

start();
