/* 「持ち物」タブ: 買った物・サイズ・リビングポイントの表示と編集
 * データは Supabase の items / sizes テーブル（RLS: 本人 + is_allowed()）。
 * - 物のカテゴリは items.category 列が正。data.category は保存のたびに合わせる
 * - カテゴリの並び順と空のカテゴリは、items の特別な行 META_ID に入れる（一覧・件数・検索には出さない）
 * - 「よごれ」（汚れ別の落とし方）は items の id が stain: の行。表示と編集は stains.js
 * - 写真は photo_id だけを持ち、本体は photos テーブル（photos.js）
 * - 「取り込み」「書き出し」は design/items.json・sizes.json・photos.json と同じ形式 */

const ITEMS_CAT_KEY = 'memo.items.cat';
const SIZE_CAT = '__sizes';
const STAIN_CAT = '__stains';
const ALL_CAT = '';
const NO_CAT = '未分類';
const META_ID = 'meta:categories';
const SPEC_LABELS = {
  size_name: 'サイズ', style_name: 'スタイル', color_name: '色', pattern_name: 'パターン', set_name: 'セット', flavor_name: '味',
  number_of_items: '個数', unit_count: '数量', connector_type: 'コネクター', platform_for_display: '対応機種', capacity: '容量',
  connectivity_technology: '接続方式', memory_storage_capacity: '記憶容量', scent_name: '香り', package_size_name: 'パッケージサイズ',
  cable_length: 'ケーブルの長さ', model: 'モデル', edition: 'エディション', item_shape: '形', configuration_name: '構成',
};

const itemsState = {
  loaded: false,
  loading: false,
  error: '',
  items: [],
  sizes: [],
  stains: [],
  catOrder: [],
  cat: load(ITEMS_CAT_KEY) || ALL_CAT,
  query: '',
  selectedId: null,
  showDetail: false, // 狭い画面で詳細を表示中
};
let itemEdit = null; // 編集中: { kind: 'item' | 'size', id, node, values(), initial, saving, save() }
let searchCache = new WeakMap();

function resetItems() {
  itemEdit = null;
  Object.assign(itemsState, { loaded: false, loading: false, error: '', items: [], sizes: [], stains: [], catOrder: [], query: '', selectedId: null, showDetail: false });
  clearPhotos();
  $('items-search').value = '';
  for (const id of ['items-cats', 'items-list', 'items-detail', 'items-sizes']) $(id).replaceChildren();
  if ($('category-dialog').open) $('category-dialog').close();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function actionButton(label, onClick, className = '') {
  const button = el('button', className, label);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

const itemName = (item) => item.name || item.title || item.id;

/* DB */
async function run(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// 対象の行がないと Supabase はエラーを返さないので、変わった行数で確かめる
async function runOne(query) {
  const rows = await run(query.select('id'));
  if (!rows.length) throw new Error('対象のデータが見つかりません。ページを再読み込みしてください');
}

async function loadItems() {
  itemsState.loading = true;
  itemsState.error = '';
  renderItems();
  try {
    const [rows, sizes] = await Promise.all([
      run(db.from('items').select('id, category, data')),
      run(db.from('sizes').select('id, brand, kind, size, note').order('id')),
    ]);
    const meta = rows.find((row) => row.id === META_ID);
    itemsState.catOrder = (meta?.data?.order || []).filter((name) => typeof name === 'string' && name);
    itemsState.stains = rows.filter((row) => isStainId(row.id)).map((row) => ({ ...row.data, id: row.id }));
    itemsState.items = rows.filter((row) => row.id !== META_ID && !isStainId(row.id)).map((row) => ({ ...row.data, id: row.id, category: row.category || NO_CAT }));
    itemsState.sizes = sizes;
    sortItems();
    if (![ALL_CAT, SIZE_CAT, STAIN_CAT, ...categoryNames()].includes(itemsState.cat)) setCat(ALL_CAT);
    itemsState.loaded = true;
  } catch (error) {
    itemsState.error = error.message;
  }
  itemsState.loading = false;
  renderItems();
}

async function saveCatOrder(order) {
  await run(db.from('items').upsert(
    { id: META_ID, category: '', data: { id: META_ID, category: '', order }, updated_at: new Date().toISOString() },
    { onConflict: 'user_id,id' },
  ));
  itemsState.catOrder = order;
}

/* カテゴリ */
function categoryCounts() {
  const counts = new Map();
  for (const item of itemsState.items) counts.set(item.category, (counts.get(item.category) || 0) + 1);
  return counts;
}

// 決めた順 → まだ順番のないもの（件数の多い順）→ 未分類
function categoryNames() {
  const counts = categoryCounts();
  const rest = [...counts].filter(([name]) => name !== NO_CAT && !itemsState.catOrder.includes(name)).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const names = [...itemsState.catOrder.filter((name) => name !== NO_CAT), ...rest];
  if (counts.has(NO_CAT)) names.push(NO_CAT);
  return names;
}

function sortItems() {
  const order = new Map(categoryNames().map((name, index) => [name, index]));
  itemsState.items.sort((a, b) => (order.get(a.category) - order.get(b.category)) || (a.group ?? 0) - (b.group ?? 0));
  itemsState.sizes.sort((a, b) => a.brand.localeCompare(b.brand, 'en', { sensitivity: 'base' }) || a.id - b.id);
  sortStains();
}

function setCat(value) {
  itemsState.cat = value;
  store(ITEMS_CAT_KEY, value);
}

function clearItemSearch() {
  itemsState.query = '';
  $('items-search').value = '';
}

/* 編集中の保護 */
function itemEditDirty() {
  return Boolean(itemEdit) && (itemEdit.saving || itemEdit.values() !== itemEdit.initial);
}

// 編集を終えてよければ true。変更があれば確認する
async function leaveItemEdit() {
  if (!itemEdit) return true;
  if (itemEdit.saving) return false;
  if (itemEditDirty() && !(await confirmDialog('保存していない変更があります。破棄しますか？', { ok: '破棄', danger: true }))) return false;
  itemEdit = null;
  return true;
}

function setEditBusy(edit, busy) {
  edit.saving = busy;
  edit.node.querySelectorAll('button, input, textarea, select').forEach((node) => { node.disabled = busy; });
}

// 保存中は操作を止め、失敗したら入力をそのまま残す
async function saveEdit(edit, action, message) {
  if (edit.saving) return;
  setEditBusy(edit, true);
  try {
    await action();
  } catch (error) {
    setEditBusy(edit, false);
    toast(`保存できませんでした: ${error.message}`, { error: true });
    return;
  }
  if (itemEdit === edit) itemEdit = null;
  sortItems();
  toast(message);
  renderItems();
}

function saveItemEdit() {
  itemEdit?.save();
}

async function selectItems() {
  if (itemsActive || !(await canLeave())) return;
  karaokeActive = false;
  itemsActive = true;
  store(LAST_KEY, 'items');
  render();
  scrollActiveTab();
}

/* 絞り込み */
function searchText(item) {
  if (!searchCache.has(item)) {
    searchCache.set(item, [
      item.name, item.title, item.brand, item.category, item.subcategory, item.my_size,
      ...(item.tips || []).map((tip) => `${tip.situation} ${tip.how}`),
    ].join(' ').toLowerCase());
  }
  return searchCache.get(item);
}

const searchWords = () => itemsState.query.toLowerCase().split(/\s+/).filter(Boolean);

function visibleItems() {
  const words = searchWords();
  return itemsState.items.filter((item) => {
    // 検索中は全カテゴリから探す
    if (!words.length && itemsState.cat && item.category !== itemsState.cat) return false;
    const text = searchText(item);
    return words.every((word) => text.includes(word));
  });
}

const sizesMode = () => itemsState.cat === SIZE_CAT && !itemsState.query.trim();
const stainsMode = () => itemsState.cat === STAIN_CAT && !itemsState.query.trim();

/* 描画 */
function renderItems() {
  $('items').hidden = !itemsActive;
  if (!itemsActive) return;
  if (!itemsState.loaded && !itemsState.loading && !itemsState.error) {
    loadItems();
    return;
  }

  renderItemCats();
  $('items-body').hidden = sizesMode();
  $('items-sizes').hidden = !sizesMode();
  $('items-body').classList.toggle('show-detail', itemsState.showDetail);
  for (const id of ['items-add', 'items-cat-edit', 'items-import', 'items-export']) $(id).disabled = !itemsState.loaded || itemsState.loading;

  if (itemsState.loading) renderItemsSkeleton();
  else if (itemsState.error) renderItemsMessage(`読み込めませんでした: ${itemsState.error}`);
  else if (!itemsState.items.length && !itemsState.sizes.length && !itemsState.stains.length && !itemEdit) renderItemsMessage('まだデータがありません。「＋ 追加」で登録するか、メニューの「取り込み」で items.json・sizes.json・stains.json を選んでください。');
  else if (sizesMode()) renderSizes();
  else renderItemList();
}

function renderItemCats() {
  const box = $('items-cats');
  box.replaceChildren();
  const counts = categoryCounts();
  const chip = (value, label, count) => {
    const button = actionButton('', async () => {
      if (!(await leaveItemEdit())) return;
      setCat(value);
      clearItemSearch();
      itemsState.showDetail = false;
      renderItems();
    }, 'chip');
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(itemsState.cat === value && !itemsState.query.trim()));
    button.append(el('span', null, label), el('span', 'chip-count', String(count)));
    box.append(button);
  };
  chip(ALL_CAT, 'すべて', itemsState.items.length);
  for (const name of categoryNames()) chip(name, name, counts.get(name) || 0);
  chip(SIZE_CAT, '👕 サイズ', itemsState.sizes.length);
  chip(STAIN_CAT, '🧽 よごれ', itemsState.stains.length);
  box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderItemsSkeleton() {
  const list = $('items-list');
  list.replaceChildren();
  for (let i = 0; i < 9; i += 1) list.append(el('div', 'item-tile skeleton'));
  $('items-detail').replaceChildren();
}

function renderItemsMessage(message) {
  $('items-body').hidden = false;
  $('items-body').classList.remove('show-detail');
  $('items-sizes').hidden = true;
  $('items-list').replaceChildren(el('p', 'items-message', message));
  $('items-detail').replaceChildren();
}

// 一覧に出すまとまり。よごれは場所ごと、検索中は合うよごれを先に出す
function listGroups() {
  if (stainsMode()) return stainGroups();
  const items = visibleItems();
  const stains = searchWords().length ? visibleStains() : [];
  if (!stains.length) return [{ title: '', rows: items }];
  return [{ title: '🧽 よごれ', rows: stains }, { title: '🏠 持ち物', rows: items }].filter((group) => group.rows.length);
}

function itemTile(item) {
  const tile = actionButton('', () => selectItem(item.id, true), 'item-tile');
  tile.dataset.id = item.id;
  tile.setAttribute('role', 'option');
  tile.setAttribute('aria-selected', String(item.id === itemsState.selectedId));
  const stain = isStainId(item.id);
  tile.append(stain ? stainImage(item, 'item-thumb stain-thumb') : photoImage(item, itemName(item), 'item-thumb'));
  const text = el('span', 'item-tile-text');
  text.append(el('span', 'item-tile-name', itemName(item)));
  if (!stain) text.append(el('span', 'item-tile-brand', [item.brand, item.tips?.length ? `💡${item.tips.length}` : ''].filter(Boolean).join(' · ')));
  tile.append(text);
  return tile;
}

function renderItemList() {
  const groups = listGroups();
  const rows = groups.flatMap((group) => group.rows);
  const list = $('items-list');
  list.replaceChildren();
  if (!rows.length) list.append(el('p', 'items-message', stainsMode() ? 'まだよごれのデータがありません。「＋ 追加」で登録するか、メニューの「取り込み」で stains.json を選んでください。' : '該当する物がありません。'));
  if (!rows.some((row) => row.id === itemsState.selectedId)) itemsState.selectedId = rows[0]?.id ?? null;

  for (const group of groups) {
    if (group.title) list.append(el('h3', 'items-group', group.title));
    for (const row of group.rows) list.append(itemTile(row));
  }
  renderItemDetail();
}

async function selectItem(id, openDetail = false) {
  if (itemEdit && itemEdit.id === id) return true;
  if (itemEdit && !(await leaveItemEdit())) return false;
  itemsState.selectedId = id;
  if (openDetail) itemsState.showDetail = true;
  $('items-list').querySelectorAll('.item-tile').forEach((tile) => {
    tile.setAttribute('aria-selected', String(tile.dataset.id === id));
  });
  $('items-body').classList.toggle('show-detail', itemsState.showDetail);
  renderItemDetail();
  $('items-detail').scrollTop = 0;
  $('items-list').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  return true;
}

function fieldRows(dl, rows) {
  let prev = null;
  for (const [label, value] of rows) {
    if (!value) continue;
    dl.append(el('dt', null, label === prev ? '' : label)); // 同じ見出しは続けて出さない
    prev = label;
    dl.append(el('dd', null, value));
  }
}

function splitPairs(text, separator) {
  return text.split(separator).map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf(':');
    if (index < 0) return ['', part];
    const key = part.slice(0, index).trim();
    return [SPEC_LABELS[key] || key, part.slice(index + 1).trim()];
  });
}

function infoBox(title) {
  const box = el('section', 'item-box');
  box.append(el('h3', null, title));
  return box;
}

function detailActions(onEdit, onDelete) {
  const actions = el('div', 'item-actions');
  actions.append(actionButton('← 一覧', () => {
    itemsState.showDetail = false;
    $('items-body').classList.remove('show-detail');
  }, 'item-back'));
  actions.append(actionButton('編集', onEdit), actionButton('削除', onDelete, 'danger-text'));
  return actions;
}

function renderItemDetail() {
  const detail = $('items-detail');
  // 編集中のフォームは作り直さない（入力とカーソルを残す）
  if (itemEdit?.kind === 'item') {
    if (!detail.contains(itemEdit.node)) detail.replaceChildren(itemEdit.node);
    return;
  }
  detail.replaceChildren();
  if (isStainId(itemsState.selectedId)) {
    renderStainDetail(detail);
    return;
  }
  const item = itemsState.items.find((other) => other.id === itemsState.selectedId);
  if (!item) return;

  const actions = detailActions(() => editItem(item), () => deleteItem(item));

  const head = el('header', 'item-head');
  const top = el('div', 'item-head-top');
  top.append(el('h2', null, itemName(item)), actions);
  head.append(top);
  const meta = el('p', 'item-meta');
  meta.textContent = [item.brand, [item.category, item.subcategory].filter(Boolean).join(' / ')].filter(Boolean).join(' · ');
  head.append(meta);
  if (item.title && item.title !== itemName(item)) head.append(el('p', 'item-title', item.title));
  detail.append(head);

  const boxes = el('div', 'item-boxes');

  const data = infoBox('データ');
  const mine = item.my_size ? splitPairs(item.my_size, ';') : [];
  if (mine.length) {
    data.append(el('p', 'item-mine-label', '選んだオプション'));
    const dl = el('dl', 'item-fields item-mine');
    fieldRows(dl, mine.map(([k, v]) => [k || 'オプション', v]));
    data.append(dl);
  }
  if (item.spec) {
    const dl = el('dl', 'item-fields');
    fieldRows(dl, splitPairs(item.spec, ' / ').map(([k, v]) => [k || '仕様', v]));
    data.append(dl);
  }
  if (item.features?.length) {
    const ul = el('ul', 'item-features');
    for (const feature of item.features) ul.append(el('li', null, feature));
    data.append(ul);
  }
  if (data.childElementCount > 1) boxes.append(data);

  const howto = infoBox('使い方・お手入れ');
  const dl = el('dl', 'item-fields item-long');
  fieldRows(dl, [['使い方', item.usage], ['お手入れ', item.care], ['メモ', item.notes]]);
  howto.append(dl);
  if (item.info_source) howto.append(el('p', 'item-source', `出典: ${item.info_source}`));
  if (dl.childElementCount || item.info_source) boxes.append(howto);

  detail.append(boxes);

  if (item.tips?.length) {
    const tips = el('section', 'item-tips');
    tips.append(el('h3', null, '💡 リビングポイント'));
    for (const tip of item.tips) {
      const row = el('div', 'tip');
      const body = el('div', 'tip-body');
      body.append(el('strong', 'tip-situation', tip.situation));
      const how = el('div', 'markdown tip-how');
      how.innerHTML = renderMarkdown(tip.how || '');
      body.append(how);
      if (tip.source) body.append(el('p', 'item-source', `出典: ${tip.source}`));
      row.append(body);
      if (hasPhoto(tip)) {
        const photo = actionButton('', () => openPhoto(tip, tip.image_caption), 'tip-photo');
        photo.title = '大きく表示';
        photo.append(photoImage(tip, tip.image_caption, 'tip-thumb'));
        photo.append(el('span', 'tip-caption', tip.image_caption || '汚れの例'));
        row.append(photo);
      }
      tips.append(row);
    }
    detail.append(tips);
  }
}

/* 物の編集 */
const toLines = (text, separator) => (text || '').split(separator).map((part) => part.trim()).filter(Boolean);
const fromLines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);
// 「サイズ：L」のように全角コロンで書いた行も項目名として扱う
const normalizePair = (line) => (line.includes(':') ? line : line.replace(/^([^：]{1,20})：\s*/, '$1: '));

function formField(label, node, hint) {
  const wrap = el('label', 'form-field');
  wrap.append(el('span', 'form-label', label));
  if (hint) wrap.append(el('span', 'form-hint', hint));
  wrap.append(node);
  return wrap;
}

function textInput(value, type = 'text') {
  const input = el('input');
  input.type = type;
  input.value = value || '';
  input.autocomplete = 'off';
  return input;
}

function textArea(value, rows = 3) {
  const area = el('textarea', 'form-area');
  area.rows = rows;
  area.value = value || '';
  area.spellcheck = false;
  return area;
}

function tipForm(tip, onRemove) {
  const node = el('div', 'tip-form');
  const fields = {
    situation: textInput(tip.situation),
    how: textArea(tip.how, Math.min(12, Math.max(3, (tip.how || '').split('\n').length))),
    source: textInput(tip.source),
    image_caption: textInput(tip.image_caption),
  };
  const photo = photoField(tip);
  photo.listen(node);
  node.append(
    formField('こんなとき', fields.situation),
    formField('どうする', fields.how, 'マークダウンで書けます（表・リストなど）。Ctrl+/ で記法一覧'),
    formField('出典', fields.source),
    photo.node,
    formField('写真の説明', fields.image_caption),
  );
  const row = { tip, node, fields, photo };
  node.append(actionButton('このリビングポイントを削除', () => onRemove(row), 'danger-text tip-remove'));
  return row;
}

function itemForm(item) {
  const form = el('form', 'item-form');
  form.noValidate = true;
  const category = el('select');
  for (const name of new Set([...categoryNames(), NO_CAT])) category.append(new Option(name, name));
  category.value = item.category;

  const initialLines = {
    my_size: toLines(item.my_size, ';').map((part) => part.replace(/^([^:]+):/, (whole, key) => (SPEC_LABELS[key.trim()] ? `${SPEC_LABELS[key.trim()]}:` : whole))).join('\n'),
    spec: toLines(item.spec, ' / ').join('\n'),
  };
  const fields = {
    name: textInput(item.name),
    title: textInput(item.title),
    brand: textInput(item.brand),
    category,
    subcategory: textInput(item.subcategory),
    my_size: textArea(initialLines.my_size, 3),
    spec: textArea(initialLines.spec, 5),
    features: textArea((item.features || []).join('\n'), 5),
    usage: textArea(item.usage, 5),
    care: textArea(item.care, 5),
    notes: textArea(item.notes, 2),
    info_source: textInput(item.info_source),
  };
  fields.name.placeholder = item.title || '';
  const photo = photoField(item);
  photo.listen(form);
  const pair = (...nodes) => {
    const row = el('div', 'form-pair');
    row.append(...nodes);
    return row;
  };

  const tipsBox = el('section', 'form-tips');
  const tipsList = el('div');
  let tipRows = [];
  const addTip = (tip) => {
    const row = tipForm(tip, async (target) => {
      const name = target.fields.situation.value.trim() || '新しいリビングポイント';
      if (!(await confirmDialog(`「${name}」を削除しますか？\n「保存」を押すと確定します。`, { ok: '削除', danger: true }))) return;
      tipRows = tipRows.filter((other) => other !== target);
      target.node.remove();
    });
    tipRows.push(row);
    tipsList.append(row.node);
    return row;
  };
  (item.tips || []).forEach(addTip);
  tipsBox.append(el('h3', null, '💡 リビングポイント'), tipsList, actionButton('＋ リビングポイントを追加', () => addTip({}).fields.situation.focus()));

  form.append(
    formField('名前', fields.name),
    formField('元の商品名', fields.title),
    pair(formField('ブランド', fields.brand), formField('カテゴリ', fields.category), formField('分類', fields.subcategory)),
    photo.node,
    formField('選んだオプション', fields.my_size, '1行に1つ（例: サイズ: L）'),
    formField('仕様', fields.spec, '1行に1つ（例: 重さ: 1.2kg）'),
    formField('特徴', fields.features, '1行に1つ'),
    formField('使い方', fields.usage),
    formField('お手入れ', fields.care),
    formField('メモ', fields.notes),
    formField('出典', fields.info_source),
    tipsBox,
  );

  const values = () => JSON.stringify([
    Object.values(fields).map((field) => field.value),
    photo.value(),
    tipRows.map((row) => [...Object.values(row.fields).map((field) => field.value), row.photo.value()]),
  ]);

  // 入力から保存する内容を作る。問題があれば、その欄と理由を返す
  const read = () => {
    const busy = [photo, ...tipRows.map((row) => row.photo)].find((field) => field.busy());
    if (busy) return { field: busy, message: '写真を処理中です。少し待ってから保存してください' };
    const data = { ...item };
    for (const key of ['name', 'title', 'brand', 'category', 'subcategory', 'usage', 'care', 'notes', 'info_source']) data[key] = fields[key].value.trim();
    if (!data.name) return { field: fields.name, message: '名前を入力してください' };
    delete data.url; // 以前の商品ページ URL は使わない
    photo.apply(data);
    // 触っていない欄は元の文字列をそのまま残す
    if (fields.my_size.value !== initialLines.my_size) {
      const keys = new Map(Object.entries(SPEC_LABELS).map(([key, label]) => [label, key]));
      data.my_size = fromLines(fields.my_size.value).map((line) => normalizePair(line).replace(/;/g, '；').replace(/^([^:]+):/, (whole, label) => (keys.has(label.trim()) ? `${keys.get(label.trim())}:` : whole))).join('; ');
    }
    if (fields.spec.value !== initialLines.spec) data.spec = fromLines(fields.spec.value).map((line) => normalizePair(line).replace(/ \/ /g, '/')).join(' / ');
    data.features = fromLines(fields.features.value);
    data.tips = [];
    for (const row of tipRows) {
      const tip = { ...row.tip };
      for (const [key, field] of Object.entries(row.fields)) {
        const value = field.value.trim();
        if (value) tip[key] = value;
        else delete tip[key];
      }
      if (!row.photo.filled() && !Object.values(row.fields).some((field) => field.value.trim())) continue; // 空の行は保存しない
      if (!tip.situation) return { field: row.fields.situation, message: '「こんなとき」を入力してください' };
      row.photo.apply(tip);
      tip.how ??= '';
      data.tips.push(tip);
    }
    return { data, photos: [photo, ...tipRows.map((row) => row.photo)].flatMap((field) => field.added()) };
  };
  return { form, fields, photo, values, read };
}

function editItem(item) {
  const isNew = !item;
  const base = item || { id: `custom:${crypto.randomUUID()}`, category: [ALL_CAT, SIZE_CAT, STAIN_CAT].includes(itemsState.cat) ? NO_CAT : itemsState.cat };
  const { form, fields, photo, values, read } = itemForm(base);

  const save = () => {
    const { data, photos, field, message } = read();
    if (!data) {
      toast(message, { error: true });
      field.focus();
      return;
    }
    const row = { category: data.category, data, updated_at: new Date().toISOString() };
    const moved = !isNew && data.category !== item.category;
    return saveEdit(edit, async () => {
      const before = visibleItems();
      await savePhotos(photos);
      if (isNew) await run(db.from('items').insert({ id: data.id, ...row }));
      else await runOne(db.from('items').update(row).eq('id', data.id));
      itemsState.items = [...itemsState.items.filter((other) => other.id !== data.id), data];
      await removeUnusedPhotos(item);
      itemsState.selectedId = data.id;
      itemsState.showDetail = true;
      if (visibleItems().includes(data)) return;
      if (isNew) {
        // 追加した物が見える場所へ移る
        clearItemSearch();
        if (itemsState.cat !== ALL_CAT) setCat(data.category);
        return;
      }
      // 見ていた一覧にとどまり、隣の物を選ぶ
      const index = before.findIndex((other) => other.id === data.id);
      itemsState.selectedId = (before[index + 1] || before[index - 1])?.id ?? null;
      itemsState.showDetail = false;
    }, isNew ? '追加しました。' : moved ? `保存しました。「${data.category}」に移動しました。` : '保存しました。');
  };

  const edit = openDetailForm({ id: base.id, form, photo, values, save, isNew, title: isNew ? '物を追加' : '編集', focus: fields.name });
}

// 詳細の場所に編集フォームを開く（物・よごれ共通）
function openDetailForm({ id, form, photo, values, save, isNew, title, focus }) {
  const bar = el('div', 'form-bar');
  const submit = el('button', 'primary', '保存');
  submit.type = 'submit';
  submit.title = 'Ctrl+S';
  bar.append(el('h2', null, title), actionButton('キャンセル', async () => {
    if (!(await leaveItemEdit())) return;
    if (isNew) itemsState.showDetail = false;
    renderItems();
  }), submit);
  form.prepend(bar);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save();
  });
  // 1行の欄で Enter を押しただけでは保存しない（変換の確定と間違えやすい）
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') event.preventDefault();
  });

  const edit = { kind: 'item', id, node: form, photo, values, initial: values(), saving: false, save };
  itemEdit = edit;
  itemsState.showDetail = true;
  renderItems();
  $('items-detail').scrollTop = 0;
  focus.focus();
  return edit;
}

async function deleteItem(item) {
  if (!(await confirmDialog(`「${itemName(item)}」を削除しますか？\n元に戻せません。`, { ok: '削除', danger: true }))) return;
  const before = visibleItems();
  const index = before.findIndex((other) => other.id === item.id);
  try {
    await runOne(db.from('items').delete().eq('id', item.id));
  } catch (error) {
    toast(`削除できませんでした: ${error.message}`, { error: true });
    return;
  }
  itemsState.items = itemsState.items.filter((other) => other.id !== item.id);
  removeUnusedPhotos(item);
  if (itemsState.selectedId === item.id) {
    itemsState.selectedId = (before[index + 1] || before[index - 1])?.id ?? null;
    itemsState.showDetail = false;
  }
  toast('削除しました。');
  renderItems();
}

/* サイズ表 */
function renderSizes() {
  const box = $('items-sizes');
  const edit = itemEdit?.kind === 'size' ? itemEdit : null;
  if (edit && box.contains(edit.node)) return; // 入力中の行を残す
  box.replaceChildren();
  const table = el('table', 'sizes-table');
  const head = el('tr');
  for (const label of ['ブランド', '種類', 'サイズ', 'cm・メモ', '']) head.append(el('th', null, label));
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  if (edit && edit.id === null) body.append(edit.node);
  let prev = null;
  for (const row of itemsState.sizes) {
    if (edit?.id === row.id) {
      body.append(edit.node);
      prev = null;
      continue;
    }
    const tr = el('tr', row.brand === prev ? '' : 'brand-start');
    const actions = el('td', 'sizes-actions');
    const label = `${row.brand} ${row.kind}`;
    const editButton = actionButton('編集', async () => { if (await leaveItemEdit()) editSize(row); });
    const deleteButton = actionButton('削除', () => deleteSize(row), 'danger-text');
    editButton.setAttribute('aria-label', `${label} を編集`);
    deleteButton.setAttribute('aria-label', `${label} を削除`);
    actions.append(editButton, deleteButton);
    tr.append(
      el('td', 'sizes-brand', row.brand === prev ? '' : row.brand),
      el('td', null, row.kind),
      el('td', 'sizes-size', row.size),
      el('td', 'sizes-note', row.note),
      actions,
    );
    body.append(tr);
    prev = row.brand;
  }
  table.append(thead, body);
  box.append(table);
}

function editSize(row) {
  const node = el('tr', 'sizes-edit brand-start');
  const labels = { brand: 'ブランド', kind: '種類', size: 'サイズ', note: 'cm・メモ' };
  const fields = {};
  for (const [key, label] of Object.entries(labels)) {
    fields[key] = textInput(row?.[key]);
    fields[key].setAttribute('aria-label', label);
    fields[key].placeholder = label;
    const cell = el('td');
    cell.append(fields[key]);
    node.append(cell);
  }
  const values = () => JSON.stringify(Object.values(fields).map((field) => field.value));
  const save = () => {
    const data = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value.trim()]));
    const missing = ['brand', 'kind', 'size'].find((key) => !data[key]);
    if (missing) {
      toast(`「${labels[missing]}」を入力してください`, { error: true });
      fields[missing].focus();
      return;
    }
    saveEdit(edit, async () => {
      if (row) {
        await runOne(db.from('sizes').update(data).eq('id', row.id));
        itemsState.sizes = itemsState.sizes.map((other) => (other.id === row.id ? { ...row, ...data } : other));
      } else {
        const [added] = await run(db.from('sizes').insert(data).select('id, brand, kind, size, note'));
        itemsState.sizes = [...itemsState.sizes, added];
      }
    }, row ? '保存しました。' : '追加しました。');
  };
  const cancel = async () => { if (await leaveItemEdit()) renderItems(); };
  const actions = el('td', 'sizes-actions');
  actions.append(actionButton('保存', save, 'primary'), actionButton('キャンセル', cancel));
  node.append(actions);
  node.addEventListener('keydown', (event) => {
    if (event.isComposing || event.target.tagName !== 'INPUT') return;
    if (event.key === 'Enter') save();
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      cancel();
    }
  });

  const edit = { kind: 'size', id: row?.id ?? null, node, values, initial: values(), saving: false, save };
  itemEdit = edit;
  renderItems();
  fields.brand.focus();
}

async function deleteSize(row) {
  if (!(await confirmDialog(`「${row.brand} ${row.kind} ${row.size}」を削除しますか？\n元に戻せません。`, { ok: '削除', danger: true }))) return;
  try {
    await runOne(db.from('sizes').delete().eq('id', row.id));
  } catch (error) {
    toast(`削除できませんでした: ${error.message}`, { error: true });
    return;
  }
  itemsState.sizes = itemsState.sizes.filter((other) => other.id !== row.id);
  toast('削除しました。');
  if (itemEdit?.kind === 'size') itemEdit.node.remove(); // 編集中の行は保ったまま表を作り直す
  renderItems();
}

/* カテゴリ編集 */
let renamingCat = null;
let catBusy = false;

// 失敗しても DB と画面がずれないように、読み込み直す
async function changeCategories(action, message) {
  if (catBusy) return false;
  catBusy = true;
  renderCategoryList();
  let ok = true;
  try {
    await action();
    sortItems();
    if (message) toast(message);
  } catch (error) {
    ok = false;
    toast(`保存できませんでした: ${error.message}`, { error: true });
    await loadItems();
  }
  catBusy = false;
  renderCategoryList();
  renderItems();
  return ok;
}

function moveItemsToCategory(from, to) {
  // '' は未分類として表示しているので、未分類以外だけがここに来る
  return run(db.from('items').update({ category: to, updated_at: new Date().toISOString() }).eq('category', from).neq('id', META_ID)).then(() => {
    itemsState.items = itemsState.items.map((item) => (item.category === from ? { ...item, category: to } : item));
    if (itemsState.cat === from) setCat(to);
  });
}

function checkCategoryName(name, current = null) {
  if (!name) return 'カテゴリ名を入力してください';
  if (name === SIZE_CAT || name === STAIN_CAT || name === NO_CAT) return 'この名前は使えません';
  if (name !== current && categoryNames().includes(name)) return '同じ名前のカテゴリがあります';
  return '';
}

const orderedNames = () => categoryNames().filter((name) => name !== NO_CAT);

function renameCategory(from, value) {
  const to = value.trim();
  if (to === from) {
    renamingCat = null;
    renderCategoryList();
    return;
  }
  const problem = checkCategoryName(to, from);
  if (problem) {
    toast(problem, { error: true });
    return;
  }
  const order = orderedNames().map((name) => (name === from ? to : name));
  changeCategories(async () => {
    await moveItemsToCategory(from, to);
    await saveCatOrder(order);
    renamingCat = null;
  }, 'カテゴリ名を変更しました。');
}

function moveCategory(name, step) {
  const order = orderedNames();
  const index = order.indexOf(name);
  order.splice(index, 1);
  order.splice(index + step, 0, name);
  changeCategories(() => saveCatOrder(order));
}

async function deleteCategory(name) {
  const count = categoryCounts().get(name) || 0;
  const detail = count ? `\nこのカテゴリの${count}件は「${NO_CAT}」に移ります。` : '';
  if (!(await confirmDialog(`カテゴリ「${name}」を削除しますか？${detail}\n元に戻せません。`, { ok: '削除', danger: true }))) return;
  const order = orderedNames().filter((other) => other !== name);
  changeCategories(async () => {
    if (count) await moveItemsToCategory(name, NO_CAT);
    await saveCatOrder(order);
    if (itemsState.cat === name) setCat(ALL_CAT);
  }, '削除しました。');
}

function renderCategoryList() {
  const list = $('category-list');
  const counts = categoryCounts();
  const names = categoryNames();
  const movable = orderedNames();
  list.replaceChildren();
  let focus = null;
  for (const name of names) {
    const li = el('li');
    if (name === renamingCat) {
      const input = textInput(name);
      input.setAttribute('aria-label', '新しいカテゴリ名');
      const cancel = () => {
        renamingCat = null;
        renderCategoryList();
      };
      input.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') renameCategory(name, input.value);
        if (event.key === 'Escape') {
          event.preventDefault(); // ダイアログは閉じない
          cancel();
        }
      });
      li.append(input, actionButton('保存', () => renameCategory(name, input.value), 'primary'), actionButton('キャンセル', cancel));
      focus = input;
    } else {
      li.append(el('span', 'category-name', name), el('span', 'chip-count', String(counts.get(name) || 0)));
      if (name !== NO_CAT) {
        const index = movable.indexOf(name);
        const up = actionButton('↑', () => moveCategory(name, -1));
        const down = actionButton('↓', () => moveCategory(name, 1));
        up.setAttribute('aria-label', `${name} を上へ`);
        down.setAttribute('aria-label', `${name} を下へ`);
        up.disabled = index === 0;
        down.disabled = index === movable.length - 1;
        li.append(up, down, actionButton('名前変更', () => {
          renamingCat = name;
          renderCategoryList();
        }), actionButton('削除', () => deleteCategory(name), 'danger-text'));
      }
    }
    list.append(li);
  }
  if (catBusy) list.querySelectorAll('button, input').forEach((node) => { node.disabled = true; });
  else focus?.select();
}

$('items-cat-edit').addEventListener('click', async () => {
  if (!(await leaveItemEdit())) return;
  renamingCat = null;
  renderItems();
  renderCategoryList();
  $('category-dialog').showModal();
});
$('category-add').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('category-name').value.trim();
  const problem = checkCategoryName(name);
  if (problem) {
    toast(problem, { error: true });
    return;
  }
  if (await changeCategories(() => saveCatOrder([...orderedNames(), name]), '追加しました。')) $('category-name').value = '';
});
$('category-close').addEventListener('click', () => $('category-dialog').close());

/* キーボード: 一覧で ←→↑↓ */
$('items-list').addEventListener('keydown', async (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const tiles = [...$('items-list').querySelectorAll('.item-tile[data-id]')];
  const index = tiles.findIndex((tile) => tile.dataset.id === itemsState.selectedId);
  if (index < 0) return;
  let next = tiles[index + { ArrowLeft: -1, ArrowRight: 1 }[event.key]];
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // 見出しで行の数がずれるので、位置で上下の行の一番近いタイルを探す
    const current = tiles[index];
    const sign = event.key === 'ArrowDown' ? 1 : -1;
    const far = (tile) => (tile.offsetTop - current.offsetTop) * sign;
    const rowDistance = Math.min(...tiles.map(far).filter((distance) => distance > 0));
    next = tiles.filter((tile) => far(tile) === rowDistance)
      .sort((a, b) => Math.abs(a.offsetLeft - current.offsetLeft) - Math.abs(b.offsetLeft - current.offsetLeft))[0];
  }
  next ??= tiles[index];
  event.preventDefault();
  if (await selectItem(next.dataset.id)) next.focus();
});

/* 取り込み・書き出し（items.json, stains.json, sizes.json, photos.json） */
// 写真を保存する。リンクから作った写真（url つき）は、使っている所がある分だけ
async function importPhotos(photoRows, itemRows) {
  const stored = await run(db.from('items').select('id, category, data'));
  const sources = [...stored.map((row) => row.data), ...(itemRows || [])].flatMap((data) => [data, ...(data?.tips || [])]);
  const used = new Set(sources.flatMap((source) => [source?.photo_id, source?.image_url]).filter(Boolean));
  const rows = photoRows.filter((row) => !row.url || used.has(row.url) || used.has(row.id));
  for (let i = 0; i < rows.length; i += PHOTO_BATCH) {
    const part = rows.slice(i, i + PHOTO_BATCH);
    const saved = new Set((await run(db.from('photos').select('id').in('id', part.map((row) => row.id)))).map((row) => row.id));
    await savePhotos(part.filter((row) => !saved.has(row.id))); // 途中で止まっても、続きから入れられる
  }
}

// DB の中のリンクを、保存した写真に置き換える。ほかの内容は変えない
async function replaceUrls(photoRows) {
  const photos = new Map(photoRows.filter((row) => row.url).map((row) => [row.url, row]));
  const now = new Date().toISOString();
  const changed = [];
  let left = 0;
  for (const row of await run(db.from('items').select('id, category, data'))) {
    if (row.id === META_ID) continue;
    const result = detachUrls(row.data, photos);
    left += result.left;
    if (result.changed) changed.push({ id: row.id, category: row.category, data: result.data, updated_at: now });
  }
  for (let i = 0; i < changed.length; i += 50) await run(db.from('items').upsert(changed.slice(i, i + 50), { onConflict: 'user_id,id' }));
  return { count: changed.length, left };
}

async function importItemFiles(files) {
  let itemRows = null;
  let sizeRows = null;
  let photoRows = null;
  for (const file of files) {
    const rows = JSON.parse(await file.text());
    if (!Array.isArray(rows) || !rows.length) continue;
    if (rows.every((row) => row?.brand && row.kind)) sizeRows = rows;
    else if (rows.every((row) => isPhotoId(row?.id) && isPhotoData(row.data))) photoRows = [...(photoRows || []), ...rows];
    else if (rows.every((row) => row?.id && 'category' in row)) itemRows = [...(itemRows || []), ...rows]; // items.json と stains.json を一緒に選べる
  }
  if (!itemRows && !sizeRows && !photoRows) throw new Error('items.json・stains.json・sizes.json・photos.json の形式ではありません');
  const replacing = photoRows?.some((row) => row.url);

  const stainCount = itemRows?.filter((row) => isStainId(row.id)).length;
  const count = itemRows?.filter((row) => row.id !== META_ID).length - stainCount;
  const parts = [itemRows && (count || !stainCount) && `物 ${count}件`, stainCount && `よごれ ${stainCount}件`, sizeRows && `サイズ ${sizeRows.length}行`, photoRows && `写真 ${photoRows.length}枚`].filter(Boolean);
  const warnings = [
    itemRows && '・同じデータは、画面で編集した内容もファイルの内容で上書きされます。',
    sizeRows && '・今のサイズ表はすべてファイルの内容に置き換わります。',
    replacing && '・リンクの写真を、保存した写真に置き換えます。商品ページの URL は消えます。ほかの内容はそのままです。',
  ].filter(Boolean);
  if (!(await confirmDialog(`${parts.join('と')}を取り込みますか？\n${warnings.join('\n')}`, { ok: '取り込み', danger: true }))) return;

  // 終わるまで編集できないようにする
  itemsState.loading = true;
  renderItems();
  try {
    if (photoRows) await importPhotos(photoRows, itemRows);
    if (itemRows) {
      const now = new Date().toISOString();
      for (let i = 0; i < itemRows.length; i += 50) {
        await run(db.from('items').upsert(
          itemRows.slice(i, i + 50).map((item) => ({ id: item.id, category: item.category || '', data: item, updated_at: now })),
          { onConflict: 'user_id,id' },
        ));
      }
    }
    if (sizeRows) {
      // 先に入れてから古い行を消す（途中で失敗しても表が空にならない）
      const old = await run(db.from('sizes').select('id'));
      await run(db.from('sizes').insert(sizeRows.map(({ brand, kind, size, note }) => ({ brand, kind, size: size || '', note: note || '' }))));
      if (old.length) await run(db.from('sizes').delete().in('id', old.map((row) => row.id)));
    }
    const replaced = replacing && (await replaceUrls(photoRows));
    toast(`取り込みました: ${parts.join('、')}${replaced ? `（${replaced.count}件のリンクを整理${replaced.left ? `、写真のないリンクが${replaced.left}件残っています` : ''}）` : ''}`);
  } finally {
    await loadItems();
  }
}

function downloadJson(name, rows) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(rows, null, 1)], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportItems() {
  const date = new Date().toLocaleDateString('sv-SE');
  const meta = itemsState.catOrder.length ? [{ id: META_ID, category: '', order: itemsState.catOrder }] : [];
  downloadJson(`items-${date}.json`, [...itemsState.items, ...itemsState.stains.map((stain) => ({ ...stain, category: '' })), ...meta]);
  if (itemsState.sizes.length) downloadJson(`sizes-${date}.json`, itemsState.sizes.map(({ brand, kind, size, note }) => ({ brand, kind, size, note })));
  const ids = [...new Set([...itemsState.items, ...itemsState.stains].flatMap(photoIds))];
  if (!ids.length) return;
  try {
    const photos = (await Promise.all(ids.map(async (id) => ({ id, data: await loadPhoto(id) })))).filter((photo) => photo.data);
    if (photos.length) downloadJson(`photos-${date}.json`, photos);
    if (photos.length < ids.length) toast(`見つからない写真が${ids.length - photos.length}枚ありました`, { error: true });
  } catch (error) {
    toast(`写真を書き出せませんでした: ${error.message}`, { error: true });
  }
}

$('items-tab').addEventListener('click', selectItems);
$('items-add').addEventListener('click', async () => {
  if (!(await leaveItemEdit())) return;
  if (sizesMode()) editSize(null);
  else if (stainsMode()) editStain(null);
  else editItem(null);
});
$('items-export').addEventListener('click', () => {
  closeMenus();
  exportItems();
});
$('items-import').addEventListener('click', async () => {
  closeMenus();
  if (!(await leaveItemEdit())) return;
  renderItems();
  $('items-file').click();
});
$('items-file').addEventListener('change', async () => {
  const files = [...$('items-file').files];
  $('items-file').value = '';
  if (!files.length) return;
  try {
    await importItemFiles(files);
  } catch (error) {
    toast(`取り込めませんでした: ${error.message}`, { error: true });
  }
});
$('items-search').addEventListener('input', async () => {
  const value = $('items-search').value;
  if (!(await leaveItemEdit())) {
    $('items-search').value = itemsState.query;
    return;
  }
  itemsState.query = value;
  itemsState.showDetail = false;
  renderItems();
});
$('items-search').addEventListener('keydown', async (event) => {
  if (event.key !== 'Escape' || event.isComposing || !$('items-search').value) return;
  event.stopPropagation();
  event.preventDefault();
  if (!(await leaveItemEdit())) return;
  clearItemSearch();
  renderItems();
});
