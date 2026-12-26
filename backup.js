/* メモのバックアップ。選んだメモを1つの .md ファイルにまとめてダウンロードする
 * 前回の日付と「入れない」メモの id は、DB の items の特別な行に置く（ブラウザには残さない） */
const BACKUP_ID = 'meta:backup';
const BACKUP_CYCLE = { every: 6, unit: 'か月' };

let backupState = null; // { last: 'YYYY-MM-DD' | null, excluded: [メモの id] }。読めていない間は null
let backupNotes = [];
let backupTurn = 0; // 読んでいる間に閉じたりログアウトしたりしたら、古い結果を捨てる

async function readBackupState() {
  const [row] = await run(db.from('items').select('id, data').eq('id', BACKUP_ID));
  const { last, excluded } = row?.data ?? {};
  return { last: ReplaceCycle.parse(last) === null ? null : last, excluded: Array.isArray(excluded) ? excluded : [] };
}

async function loadBackupState() {
  try {
    const state = await readBackupState();
    if ($('app').hidden) return; // 読んでいる間にログアウトした
    backupState = state;
  } catch (error) {
    toast(`バックアップの記録を読み込めませんでした: ${error.message}`, { error: true });
  }
  renderNotice();
}

function resetBackup() {
  backupState = null;
  if ($('backup-dialog').open) $('backup-dialog').close();
  clearBackup();
}

// 前回から6か月たったとき、または一度もしていないときに知らせる
function backupNotices() {
  if (!backupState || ![karaoke, ...tabs].some((doc) => doc.noteId)) return [];
  const { last } = backupState;
  if (last && ReplaceCycle.daysLeft({ ...BACKUP_CYCLE, last }, today()) > 0) return [];
  const text = last ? `💾 メモをバックアップする時期です（前回 ${last.replaceAll('-', '/')}）` : '💾 メモをまだバックアップしていません';
  return [{ text, late: false, done: 'バックアップ', disabled: false, onOpen: openBackup, onDone: openBackup }];
}

const isKaraokeNote = (note) => note.content.startsWith(KARAOKE_PREFIX);
const backupTitle = (note) => (isKaraokeNote(note) ? '🎤 노래방' : tabTitle(note.content));

// 各メモの前に、id と日時を書いた目印（表示されないコメント）を付ける。本文は変えない
function backupText(notes, date) {
  const parts = notes.map((note) => `<!-- mmm:memo id=${note.id} created=${note.created_at} updated=${note.updated_at} -->\n${note.content}`);
  return `<!-- mmm:backup date=${date} count=${notes.length} -->\n\n${parts.join('\n\n')}\n`;
}

const backupBoxes = () => [...$('backup-list').querySelectorAll('input')];
const chosenNotes = () => backupBoxes().flatMap((box, index) => (box.checked ? [backupNotes[index]] : []));

function renderBackupCount() {
  const count = chosenNotes().length;
  $('backup-all').checked = count > 0 && count === backupNotes.length;
  $('backup-all').indeterminate = count > 0 && count < backupNotes.length;
  $('backup-all').disabled = !backupNotes.length;
  $('backup-count').textContent = `${count}/${backupNotes.length}件`;
  $('backup-save').disabled = !count;
}

function clearBackup() {
  backupTurn += 1;
  backupNotes = [];
  $('backup-list').replaceChildren();
  $('backup-status').textContent = '';
  renderBackupCount();
}

async function openBackup() {
  closeMenus();
  clearBackup();
  const turn = backupTurn;
  $('backup-status').textContent = '読み込み中…';
  $('backup-dialog').showModal();
  try {
    // ほかの端末で保存した内容も入るように、DB から読み直す
    const [notes, state] = await Promise.all([
      run(db.from('notes').select('id, content, created_at, updated_at').order('created_at', { ascending: true })),
      readBackupState(),
    ]);
    if (turn !== backupTurn) return;
    backupNotes = notes;
    backupState = state;
  } catch (error) {
    if (turn === backupTurn) $('backup-status').textContent = `読み込めませんでした: ${error.message}`;
    return;
  }
  const { last, excluded } = backupState;
  const unsaved = [karaoke, ...tabs].some(isDirty) ? '\n編集中のまだ保存していない内容は入りません。' : '';
  $('backup-status').textContent = `前回: ${last ? last.replaceAll('-', '/') : 'なし'}${unsaved}`;
  $('backup-list').replaceChildren(...notesToRows(backupNotes, excluded));
  renderBackupCount();
  renderNotice();
}

function notesToRows(notes, excluded) {
  return notes.map((note) => {
    const row = el('li');
    const label = el('label');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !excluded.includes(note.id);
    label.append(box, el('span', 'backup-title', backupTitle(note)), el('span', 'backup-date', new Date(note.updated_at).toLocaleDateString('sv-SE').replaceAll('-', '/')));
    row.append(label);
    return row;
  });
}

async function saveBackup() {
  const notes = chosenNotes();
  if (!notes.length) return;
  const turn = backupTurn;
  const date = today();
  const name = `memo-backup-${date}.md`;
  const chosen = new Set(notes);
  const excluded = backupNotes.filter((note) => !chosen.has(note)).map((note) => note.id);
  downloadFile(name, backupText(notes, date), 'text/markdown;charset=utf-8');
  // ダウンロードが済んだかはブラウザから分からないので、本人が確かめてから記録する
  if (!(await confirmDialog(`${name}（${notes.length}件）を保存できましたか？\n「保存できた」を押すと、次のお知らせは6か月後になります。`, { ok: '保存できた' }))) return;
  if (turn !== backupTurn) return;
  $('backup-save').disabled = true;
  try {
    await run(db.from('items').upsert(
      { id: BACKUP_ID, category: '', data: { id: BACKUP_ID, category: '', last: date, excluded }, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,id' },
    ));
  } catch (error) {
    toast(`バックアップの日付を記録できませんでした: ${error.message}`, { error: true });
    if (turn === backupTurn) renderBackupCount();
    return;
  }
  if ($('app').hidden) return;
  backupState = { last: date, excluded };
  renderNotice();
  if (turn === backupTurn) $('backup-dialog').close();
  toast(`バックアップを記録しました。次は${ReplaceCycle.nextDate({ ...BACKUP_CYCLE, last: date }).replaceAll('-', '/')}です。`);
}

$('open-backup').addEventListener('click', openBackup);
$('backup-save').addEventListener('click', saveBackup);
$('backup-close').addEventListener('click', () => $('backup-dialog').close());
$('backup-dialog').addEventListener('close', clearBackup);
$('backup-list').addEventListener('change', renderBackupCount);
$('backup-all').addEventListener('change', () => {
  const { checked } = $('backup-all');
  backupBoxes().forEach((box) => { box.checked = checked; });
  renderBackupCount();
});
