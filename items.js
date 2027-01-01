/* 「家」メニュー: 持ち物・サイズ・よごれの表示と編集
 * データは Supabase の items / sizes テーブル（RLS: 本人 + is_allowed()）。
 * - 物のカテゴリは items.category 列が正。data.category は保存のたびに合わせる
 * - カテゴリの並び順と空のカテゴリは、items の特別な行 META_ID に入れる（一覧・件数・検索には出さない）
 * - 「間取り」は特別な行 PLAN_ID に入れる。表示と編集は floorplan.js
 * - 「よごれ」（汚れ別の落とし方）は items の id が stain: の行。表示と編集は stains.js
 * - 「エンタメ」の「요리 레시피」は id が recipe: の行。一覧の枠はここを使い、中身は recipes.js
 * - 写真は photo_id だけを持ち、本体は photos テーブル（photos.js）
 * - 物の説明は data.body（マークダウン）。表示・編集・検索はこれだけを使う
 *   body のない古い形式のデータ（spec・usage・tips など）は、読み込み・取り込みのときに変換し、元の項目は外す
 * - 先に一覧に要る項目だけを読んで見せ、説明は後から届く。届くまで編集はできない
 * - 交換の時期は data.replace = [{ name, every, unit, last }]（計算は replace.js）
 * - 「取り込み」「書き出し」は items・sizes・photos の json 形式 */

const ITEMS_CAT_KEY = 'memo.items.cat';
const SIZE_CAT = '__sizes';
const STAIN_CAT = '__stains';
const PLAN_CAT = '__plan';
const PAGE_CATS = { 'plan-tab': PLAN_CAT, 'sizes-tab': SIZE_CAT, 'stains-tab': STAIN_CAT }; // 「持ち物」以外のページ
const isPageCat = (value) => Object.values(PAGE_CATS).includes(value);
const ALL_CAT = '';
const NO_CAT = '未分類';
const META_ID = 'meta:categories';
const PLAN_ID = 'meta:floorplan';
const PLAN_SIZE = { cols: 24, lines: 18 }; // 広さを決めていない間取りのマス目
const isMetaId = (id) => String(id).startsWith('meta:'); // 並び順・間取り・バックアップの記録など、物ではない行
const SPEC_LABELS = {
  size_name: 'サイズ', style_name: 'スタイル', color_name: '色', pattern_name: 'パターン', set_name: 'セット', flavor_name: '味',
  number_of_items: '個数', unit_count: '数量', connector_type: 'コネクター', platform_for_display: '対応機種', capacity: '容量',
  connectivity_technology: '接続方式', memory_storage_capacity: '記憶容量', scent_name: '香り', package_size_name: 'パッケージサイズ',
  cable_length: 'ケーブルの長さ', model: 'モデル', edition: 'エディション', item_shape: '形', configuration_name: '構成',
};

const itemsState = {
  loaded: false, // 説明まで読み終えた
  listed: false, // 一覧に要る項目だけ読めた
  loading: false,
  error: '',
  items: [],
  sizes: [],
  stains: [],
  recipes: [],
  recipesOpen: false, // 「家」ではなくレシピを見ている
  otherView: { selectedId: null, showDetail: false }, // 「家」とレシピのうち、見ていない方の選択
  catOrder: [],
  rooms: [], // 間取り
  planSize: PLAN_SIZE, // 間取りの広さ
  roomId: null, // 間取りから開いた部屋。その部屋のカテゴリの物だけを出す
  cat: load(ITEMS_CAT_KEY) || ALL_CAT,
  goodsCat: ALL_CAT, // 「持ち物」で最後に見ていたカテゴリ
  selectedId: null,
  showDetail: false, // 狭い画面で詳細を表示中
};
let itemEdit = null; // 編集中: { kind: 'item' | 'size', id, node, values(), initial, saving, save() }
let searchCache = new WeakMap();

let loadTurn = 0; // 読んでいる間にログアウト・読み直しをしたら、古い結果を捨てる

function resetItems() {
  loadTurn += 1;
  itemEdit = null;
  Object.assign(itemsState, { loaded: false, listed: false, loading: false, error: '', items: [], sizes: [], stains: [], recipes: [], recipesOpen: false, otherView: { selectedId: null, showDetail: false }, catOrder: [], rooms: [], planSize: PLAN_SIZE, roomId: null, goodsCat: ALL_CAT, selectedId: null, showDetail: false });
  clearPhotos();
  resetNotices();
  for (const id of ['items-cats', 'items-list', 'items-detail', 'items-sizes', 'items-plan']) $(id).replaceChildren();
  for (const id of ['category-dialog', 'ih-dialog']) if ($(id).open) $(id).close();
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

const LIST_COLUMNS = 'id, category, name:data->>name, brand:data->>brand, photo_id:data->>photo_id, group:data->group, replace:data->replace';

async function loadItems() {
  loadTurn += 1;
  const turn = loadTurn;
  Object.assign(itemsState, { loading: true, loaded: false, listed: false, error: '' });
  renderItems();
  try {
    const goods = (columns) => run(db.from('items').select(columns).not('id', 'like', 'stain:%').not('id', 'like', 'recipe:%').not('id', 'like', 'meta:%'));
    const full = goods('id, category, data');
    full.catch(() => {}); // 失敗は下の await で受ける
    const [list, stains, recipes, metas, sizes] = await Promise.all([
      goods(LIST_COLUMNS),
      run(db.from('items').select('id, data').like('id', 'stain:%')),
      run(db.from('items').select('id, data').like('id', 'recipe:%')),
      run(db.from('items').select('id, data').like('id', 'meta:%')),
      run(db.from('sizes').select('id, brand, kind, size, note').order('id')),
    ]);
    if (turn !== loadTurn) return;
    const meta = (id) => metas.find((row) => row.id === id)?.data;
    itemsState.catOrder = (meta(META_ID)?.order || []).filter((name) => typeof name === 'string' && name);
    itemsState.rooms = readRooms(meta(PLAN_ID));
    itemsState.planSize = planSize(meta(PLAN_ID));
    itemsState.stains = stains.map((row) => ({ ...row.data, id: row.id }));
    itemsState.recipes = recipes.map((row) => ({ ...row.data, id: row.id }));
    itemsState.items = list.map((row) => ({ ...row, category: row.category || NO_CAT }));
    itemsState.sizes = sizes;
    sortItems();
    setCat(isPageCat(itemsState.cat) || categoryNames().includes(itemsState.cat) ? itemsState.cat : ALL_CAT);
    itemsState.listed = true;
    renderItems();
    refreshSearch();

    const rows = await full;
    if (turn !== loadTurn) return;
    itemsState.items = rows.map((row) => ({ ...withBody(row.data), id: row.id, category: row.category || NO_CAT }));
    sortItems();
    itemsState.loaded = true;
  } catch (error) {
    if (turn !== loadTurn) return;
    itemsState.error = error.message;
  }
  itemsState.loading = false;
  const top = $('items-list').scrollTop;
  renderItems();
  $('items-list').scrollTop = top;
  refreshSearch();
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
  sortRecipes();
}

function setCat(value) {
  itemsState.cat = value;
  itemsState.roomId = null;
  if (!isPageCat(value)) itemsState.goodsCat = value;
  store(ITEMS_CAT_KEY, value);
}

/* 編集中の保護 */
// app.js から、記法の欄とハングル入力を出すかどうかを聞かれる
function isItemMarkdownEdit() {
  return Boolean(itemEdit?.markdown);
}

function itemEditDirty() {
  return Boolean(itemEdit) && (itemEdit.saving || itemEdit.values() !== itemEdit.initial);
}

function renderEditStatus(edit) {
  if (!edit.status) return;
  const dirty = edit.values() !== edit.initial;
  let text = '';
  let className = '';
  if (edit.saving) text = '保存中…';
  else if (edit.failed && dirty) [text, className] = ['保存できませんでした', ' is-error'];
  else if (dirty) [text, className] = ['未保存の変更', ' is-dirty'];
  edit.status.textContent = text;
  edit.status.className = `status${className}`;
}

// 選んでいる物・よごれの編集を始める（Ctrl+E）
function startItemEdit() {
  if (planMode()) {
    editPlan();
    return;
  }
  if (itemEdit || !itemsState.loaded || itemsState.loading || sizesMode()) return;
  const find = (rows) => rows.find((row) => row.id === itemsState.selectedId);
  const stain = find(itemsState.stains);
  const item = find(itemsState.items);
  if (stain) editStain(stain);
  else if (item) editItem(item);
}

async function cancelItemEdit() {
  const edit = itemEdit;
  if (!edit || !(await leaveItemEdit())) return;
  if (edit.isNew) itemsState.showDetail = false;
  renderItems();
}

// 編集を終えてよければ true。変更があれば確認する
async function leaveItemEdit() {
  if (!itemEdit) return true;
  if (itemEdit.saving) return false;
  if (itemEditDirty() && !(await confirmDialog('保存していない変更があります。破棄しますか？', { ok: '破棄', danger: true }))) return false;
  itemEdit = null;
  renderSide();
  return true;
}

function setEditBusy(edit, busy) {
  edit.saving = busy;
  edit.node.querySelectorAll('button, input, textarea, select').forEach((node) => { node.disabled = busy; });
}

// 保存中は操作を止め、失敗したら入力をそのまま残す
async function saveEdit(edit, action, message) {
  if (edit.saving) return;
  // 変更がなければ保存せずに終える。失敗した後は DB に届いたか分からないので、もう一度保存する
  if (!edit.failed && edit.values() === edit.initial) {
    itemEdit = null;
    renderItems();
    return;
  }
  const closeSaving = openSaving(); // 閉じるとカーソルが元の欄に戻るよう、欄を止める前に開く
  setEditBusy(edit, true);
  renderEditStatus(edit);
  try {
    await action();
  } catch (error) {
    setEditBusy(edit, false);
    closeSaving();
    edit.failed = true;
    renderEditStatus(edit);
    edit.editor?.updateGuide();
    toast(`保存できませんでした: ${error.message}`, { error: true });
    return;
  }
  closeSaving();
  if (itemEdit === edit) itemEdit = null;
  sortItems();
  toast(message);
  renderItems();
}

function saveItemEdit() {
  itemEdit?.save();
}

async function selectItems() {
  if ((itemsActive && !recipesMode()) || !(await canLeave())) return;
  openItemsPanel(false);
  render();
  scrollActiveTab();
}

// 「家」とレシピは同じ枠を使う。切り替えても、それぞれ選んでいたものを覚えておく
function showRecipes(on) {
  if (itemsState.recipesOpen === on) return;
  const { selectedId, showDetail, otherView } = itemsState;
  Object.assign(itemsState, otherView, { recipesOpen: on, otherView: { selectedId, showDetail } });
}

function openItemsPanel(recipes) {
  showRecipes(recipes);
  karaokeActive = false;
  itemsActive = true;
  if (recipes) funPage = 'recipes';
  store(LAST_KEY, recipes ? 'recipes' : 'items');
}

// 「家」の中のページ（持ち物・サイズ・よごれ）を開く
async function selectItemPage(page) {
  if (page === activeItemPage() && !itemsState.roomId) return;
  if (!(await leaveItemEdit())) return;
  setCat(PAGE_CATS[page] ?? itemsState.goodsCat);
  itemsState.showDetail = false;
  renderItems();
}

/* 絞り込み・検索 */
function searchText(item) {
  if (!searchCache.has(item)) {
    searchCache.set(item, [item.name, item.brand, item.category, (item.body || '').replace(BODY_PHOTO, ' ')].join(' ').toLowerCase());
  }
  return searchCache.get(item);
}

function visibleItems() {
  const room = activeRoom();
  return itemsState.items.filter((item) => {
    if (room && !room.cats.includes(item.category)) return false;
    return !itemsState.cat || item.category === itemsState.cat;
  });
}

// 検索の窓（app.js）から呼ばれる。まだ読んでいなければ読み始める
function loadHome() {
  if (!itemsState.loaded && !itemsState.loading) loadItems();
}

// 検索の窓に出す、よごれ・持ち物・サイズの結果。開いているページのものを先に、名前に合うものを上に出す
function searchHome(words) {
  if (itemsState.error) return [{ title: '🏠 家', rows: [], note: `読み込めませんでした: ${itemsState.error}` }];
  if (!itemsState.listed) return [{ title: '🏠 家', rows: [], note: '読み込み中…' }];
  const byName = (rows, name) => {
    const inName = (row) => hasWords(name(row), words);
    return [...rows.filter(inName), ...rows.filter((row) => !inName(row))];
  };
  const stains = byName(findStains(words), (stain) => stain.name).map((stain) => ({
    key: stain.id,
    title: stain.name,
    side: stainPlace(stain),
    snippet: stain.cause || '',
    thumb: () => stainImage(stain, 'search-thumb stain-thumb'),
    open: () => openHome(() => openStain(stain.id)),
  }));
  const items = byName(itemsState.items.filter((item) => hasWords(searchText(item), words)), itemName).map((item) => ({
    key: item.id,
    title: itemName(item),
    side: item.category,
    snippet: hasWords(itemName(item), words) ? item.brand || '' : snippetFor((item.body || '').replace(BODY_PHOTO, ' '), words),
    thumb: () => photoImage(item, itemName(item), 'search-thumb'),
    open: () => openItem(item.id),
  }));
  const sizes = itemsState.sizes.filter((row) => hasWords([row.brand, row.kind, row.size, row.note].join(' '), words)).map((row) => ({
    key: `size:${row.id}`,
    title: `${row.brand} ${row.kind}`,
    side: row.size,
    snippet: row.note || '',
    open: () => openHome(() => openSize(row.id)),
  }));
  const groups = [
    ['stains-tab', { title: '🧽 よごれ', rows: stains }],
    ['items-tab', { title: '🏠 持ち物', rows: items, note: itemsState.loaded ? '' : '説明を読み込み中…' }],
    ['sizes-tab', { title: '👕 サイズ', rows: sizes }],
  ];
  const isOpen = ([page]) => itemsActive && page === activeItemPage();
  return [...groups.filter(isOpen), ...groups.filter((group) => !isOpen(group))].map(([, group]) => group);
}

// app.js から、上のメニューを決めるために聞かれる
function recipesMode() {
  return itemsState.recipesOpen;
}

const sizesMode = () => !recipesMode() && itemsState.cat === SIZE_CAT;
const stainsMode = () => !recipesMode() && itemsState.cat === STAIN_CAT;
const planMode = () => !recipesMode() && itemsState.cat === PLAN_CAT;
function activeItemPage() {
  if (recipesMode()) return 'recipes-tab';
  return Object.keys(PAGE_CATS).find((page) => PAGE_CATS[page] === itemsState.cat) || 'items-tab';
}

/* 描画 */
function renderItems() {
  for (const id of ['recipes-tab', 'plan-tab', 'items-tab', 'sizes-tab', 'stains-tab']) $(id).setAttribute('aria-selected', String(itemsActive && id === activeItemPage()));
  renderNotice();
  renderSide();
  $('items').hidden = !itemsActive;
  const wasEditing = $('items').classList.contains('is-editing');
  $('items').classList.toggle('is-editing', isItemMarkdownEdit());
  $('items').classList.toggle('is-planning', itemEdit?.kind === 'plan');
  $('items').classList.toggle('is-recipes', recipesMode());
  $('items-list').setAttribute('aria-label', recipesMode() ? '요리 레시피' : '持ち物一覧');
  if (!itemsActive) return;
  if (!itemsState.loaded && !itemsState.loading && !itemsState.error) {
    loadItems();
    return;
  }

  renderItemCats();
  $('items-body').hidden = sizesMode() || planMode();
  $('items-sizes').hidden = !sizesMode();
  $('items-plan').hidden = !planMode();
  $('items-add').hidden = planMode();
  $('items-cat-edit').hidden = activeItemPage() !== 'items-tab';
  $('items-body').classList.toggle('show-detail', itemsState.showDetail);
  for (const id of ['items-add', 'items-cat-edit', 'items-import', 'items-export']) $(id).disabled = !itemsState.loaded || itemsState.loading;

  if (itemsState.loading && !itemsState.listed) renderItemsSkeleton();
  else if (itemsState.error) renderItemsMessage(`読み込めませんでした: ${itemsState.error}`);
  else if (planMode()) renderPlan();
  else if (!recipesMode() && !itemsState.items.length && !itemsState.sizes.length && !itemsState.stains.length && !itemEdit) renderItemsMessage('まだデータがありません。「＋ 追加」で登録するか、メニューの「取り込み」で items.json・sizes.json・stains.json を選んでください。');
  else if (sizesMode()) renderSizes();
  else renderItemList();
  // 編集の間は一覧を隠しているので、戻ったら見ていた物の位置に合わせる
  if (wasEditing && !itemEdit) $('items-list').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' });
}

function renderItemCats() {
  const box = $('items-cats');
  box.replaceChildren();
  if (activeItemPage() !== 'items-tab') return;
  const counts = categoryCounts();
  const room = activeRoom();
  if (room) {
    const back = actionButton('', () => selectItemPage('plan-tab'), 'chip');
    back.title = '間取りに戻る';
    back.setAttribute('role', 'tab');
    back.setAttribute('aria-selected', 'true');
    back.append(el('span', null, `🗺️ ${room.name}`), el('span', 'chip-count', String(visibleItems().length)));
    box.append(back);
  }
  const chip = (value, label, count) => {
    const button = actionButton('', async () => {
      if (!(await leaveItemEdit())) return;
      setCat(value);
      itemsState.showDetail = false;
      renderItems();
    }, 'chip');
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(!room && itemsState.cat === value));
    button.append(el('span', null, label), el('span', 'chip-count', String(count)));
    box.append(button);
  };
  chip(ALL_CAT, 'すべて', itemsState.items.length);
  for (const name of categoryNames()) chip(name, name, counts.get(name) || 0);
  box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const bone = (className) => el('i', `skeleton ${className}`);

function boneLines() {
  const box = el('div', 'skeleton-lines');
  box.append(...['skeleton-line-wide', '', 'skeleton-line-medium', '', 'skeleton-line-short'].map((name) => bone(`skeleton-line ${name}`)));
  return box;
}

// 読み込む間、開いているページと同じ形のスケルトンを出す
function renderItemsSkeleton() {
  if (activeItemPage() === 'items-tab' && !itemsState.loaded) $('items-cats').replaceChildren(...Array.from({ length: 6 }, () => bone('skeleton-chip')));
  if (planMode()) {
    const body = el('div', 'plan-body');
    body.append(bone('skeleton-plan'));
    $('items-plan').replaceChildren(body);
  } else if (sizesMode()) {
    $('items-sizes').replaceChildren(boneLines());
  } else {
    $('items-list').replaceChildren(...Array.from({ length: 12 }, () => {
      const tile = el('div', 'item-tile');
      const text = el('span', 'item-tile-text');
      text.append(bone('skeleton-line'), bone('skeleton-line skeleton-line-short'));
      tile.append(bone('skeleton-thumb'), text);
      return tile;
    }));
    $('items-detail').replaceChildren(boneLines());
  }
}

function renderItemsMessage(message) {
  $('items-body').hidden = false;
  $('items-body').classList.remove('show-detail');
  $('items-sizes').hidden = true;
  $('items-plan').hidden = true;
  $('items-list').replaceChildren(el('p', 'items-message', message));
  $('items-detail').replaceChildren();
}

// 一覧に出すまとまり。よごれは場所ごと
function listGroups() {
  if (stainsMode()) return stainGroups();
  return [{ title: '', rows: recipesMode() ? itemsState.recipes : visibleItems() }];
}

function emptyListMessage() {
  if (recipesMode()) return '아직 레시피가 없습니다.';
  if (stainsMode()) return 'まだよごれのデータがありません。「＋ 追加」で登録するか、メニューの「取り込み」で stains.json を選んでください。';
  return '該当する物がありません。';
}

const tipCount = (item) => (item.body?.match(/^#{1,6}\s+💡/gmu) || []).length;

function itemTile(item) {
  const tile = actionButton('', () => selectItem(item.id, true), 'item-tile');
  tile.dataset.id = item.id;
  tile.setAttribute('role', 'option');
  tile.setAttribute('aria-selected', String(item.id === itemsState.selectedId));
  const stain = isStainId(item.id);
  tile.append(stain ? stainImage(item, 'item-thumb stain-thumb') : photoImage(item, itemName(item), 'item-thumb'));
  const text = el('span', 'item-tile-text');
  text.append(el('span', 'item-tile-name', itemName(item)));
  if (!stain && !isRecipeId(item.id)) text.append(el('span', 'item-tile-brand', [item.brand, tipCount(item) ? `💡${tipCount(item)}` : ''].filter(Boolean).join(' · ')));
  tile.append(text);
  return tile;
}

function renderItemList() {
  const groups = listGroups();
  const rows = groups.flatMap((group) => group.rows);
  const list = $('items-list');
  list.replaceChildren();
  if (!rows.length) list.append(el('p', 'items-message', emptyListMessage()));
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

// 狭い画面で一覧に戻る
const backButton = () => actionButton('← 一覧', () => {
  itemsState.showDetail = false;
  $('items-body').classList.remove('show-detail');
}, 'item-back');

function detailActions(onEdit, onDelete) {
  const actions = el('div', 'item-actions');
  actions.append(backButton());
  const buttons = [actionButton('編集', onEdit), actionButton('削除', onDelete, 'danger-text')];
  for (const button of buttons) button.disabled = !itemsState.loaded || itemsState.loading;
  actions.append(...buttons);
  return actions;
}

// 名前と印（カテゴリ・場所）、操作のボタン。詳細を下へ送っても上に残る
function detailHead(name, tag, onEdit, onDelete) {
  const head = el('header', 'detail-head');
  const title = el('div', 'detail-title');
  title.append(el('h2', null, name), el('span', 'detail-tag', tag));
  head.append(title, detailActions(onEdit, onDelete));
  return head;
}

function renderItemDetail() {
  const detail = $('items-detail');
  // 編集中のフォームは作り直さない（入力とカーソルを残す）
  if (itemEdit?.kind === 'item') {
    if (!detail.contains(itemEdit.node)) detail.replaceChildren(itemEdit.node);
    return;
  }
  detail.replaceChildren();
  if (isRecipeId(itemsState.selectedId)) {
    renderRecipeDetail(detail);
    return;
  }
  if (isStainId(itemsState.selectedId)) {
    renderStainDetail(detail);
    return;
  }
  const item = itemsState.items.find((other) => other.id === itemsState.selectedId);
  if (!item) return;

  detail.append(detailHead(itemName(item), item.category, () => editItem(item), () => deleteItem(item)));
  if (item.replace?.length) detail.append(replaceBox(item));
  if (item.body == null) {
    detail.append(boneLines()); // 説明がまだ届いていない
    return;
  }
  if (!item.body.trim()) return;
  const body = el('article', 'markdown item-body');
  drawBody(body, item.body);
  enableTasks(body);
  body.addEventListener('click', (event) => {
    const box = event.target.closest('input[type="checkbox"][data-task]');
    if (box && !toggleItemTask(item, Number(box.dataset.task))) event.preventDefault();
  });
  detail.append(body);
}

// 表示画面のチェックはすぐに保存する。保存できなければ元に戻す。受け付けたら true
let taskSaving = false;

function toggleItemTask(item, index) {
  const body = toggleTask(item.body, index);
  if (taskSaving || body == null) return false;
  taskSaving = true;
  saveItemTask(item, { ...item, body });
  return true;
}

async function saveItemTask(before, data) {
  const swap = (from, to) => { itemsState.items = itemsState.items.map((other) => (other === from ? to : other)); };
  swap(before, data); // 保存を待つ間に編集を始めても、チェックが消えないように先に反映する
  try {
    await runOne(db.from('items').update({ data, updated_at: new Date().toISOString() }).eq('id', data.id));
  } catch (error) {
    swap(data, before);
    toast(`保存できませんでした: ${error.message}`, { error: true });
  }
  taskSaving = false;
  if (!itemsActive || itemEdit || itemsState.selectedId !== data.id) return;
  const top = $('items-detail').scrollTop;
  renderItemDetail();
  $('items-detail').scrollTop = top;
}

/* 物の編集 */
const fromLines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);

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

/* 説明（マークダウン）。写真は ![説明](photo:<id>) と書く */
// 記号が書式にならないように、文字のままのマークダウンにする
function escapeMarkdown(text) {
  return String(text).trim().split('\n').map((line) => line.trim()
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/[*`~|[\]]/g, '\\$&')
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '\\_')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&')
    .replace(/^(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|[-=]+$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')).join('\\\n').replace(/^\\\n/gm, '\n');
}

// 古い形式の項目を説明（body）にまとめ、元の項目は外す
const OLD_FIELDS = ['title', 'subcategory', 'usage', 'care', 'tips', 'my_size', 'spec', 'features', 'notes', 'info_source', 'description', 'source', 'status'];

function withBody(item) {
  const body = typeof item.body === 'string' ? item.body : itemToMarkdown(item);
  const kept = Object.fromEntries(Object.entries(item).filter(([key]) => !OLD_FIELDS.includes(key)));
  return { ...kept, name: itemName(item), body };
}

function itemToMarkdown(item) {
  const parts = [];
  const list = (rows) => rows.map((row) => `- ${row}`).join('\n');
  const section = (title, body) => { if (body) parts.push(`## ${title}\n\n${body}`); };
  const pairs = (text, separator) => list(splitPairs(text || '', separator).map(([key, value]) => (key ? `${escapeMarkdown(key)}: ` : '') + escapeMarkdown(value)));

  const head = [['ブランド', item.brand], ['分類', item.subcategory], ['元の商品名', item.title]].filter(([, value]) => value);
  if (head.length) parts.push(list(head.map(([key, value]) => `${key}: ${escapeMarkdown(value)}`)));
  section('使い方', escapeMarkdown(item.usage || ''));
  section('お手入れ', escapeMarkdown(item.care || ''));
  for (const tip of item.tips || []) {
    const source = tip.image_source && !isWebUrl(tip.image_source) ? `（${tip.image_source}）` : '';
    const url = isPhotoId(tip.photo_id) ? `photo:${tip.photo_id}` : tip.image_url;
    parts.push([
      `## 💡 ${escapeMarkdown(tip.situation || '').replace(/\\?\n/g, ' ')}`,
      (tip.how || '').trim(),
      hasPhoto(tip) && `![${escapeMarkdown((tip.image_caption || '写真') + source)}](${url})`,
    ].filter(Boolean).join('\n\n'));
  }
  section('選んだオプション', pairs(item.my_size, ';'));
  section('仕様', pairs(item.spec, ' / '));
  section('特徴', list((item.features || []).map(escapeMarkdown)));
  section('メモ', escapeMarkdown(item.notes || ''));
  return parts.join('\n\n');
}

// 一覧に出すブランドは、本文の「ブランド: 」の行から取る
function brandFromBody(body) {
  const match = /^\s*(?:[-*+]\s+)?(?:\*\*)?ブランド(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(.*)$/m.exec(body);
  return match ? match[1].replace(/\\([!-/:-@[-`{-~])/g, '$1').trim() : '';
}

function drawBody(node, text) {
  // 写真の id は、消毒（DOMPurify）で残る data-photo に移してから、保存した写真に置き換える
  node.innerHTML = DOMPurify.sanitize(marked.parse(text).replace(/ src="photo:([0-9a-f-]{36})"/gi, ' data-photo="$1"'));
  node.querySelectorAll('img[data-photo]').forEach((img) => {
    const source = { photo_id: img.dataset.photo };
    const button = actionButton('', () => openPhoto(source, img.alt), 'body-photo');
    button.title = '大きく表示';
    button.append(photoImage(source, img.alt, 'body-photo-image'));
    if (img.alt) button.append(el('span', 'body-photo-caption', img.alt));
    img.replaceWith(button);
  });
  addCopyButtons(node);
}

// 新しい物の説明に、はじめから入れておくひな形
const ITEM_TEMPLATE = `- ブランド: 
- 分類: 
- 元の商品名: 

## 使い方

## お手入れ

## 💡 こんなとき

## 仕様

## メモ
`;

// ひな形のうち、何も書かなかった行と見出しを除く。自分で書いた行は変えない
function withoutBlankTemplate(body) {
  const blank = new Set(ITEM_TEMPLATE.split('\n').map((line) => line.trim()).filter(Boolean));
  const lines = body.split('\n');
  const isUnused = (line, index) => {
    if (!blank.has(line.trim())) return false;
    if (!line.startsWith('#')) return true;
    const next = lines.slice(index + 1).find((other) => other.trim());
    return next === undefined || /^#{1,2}\s/.test(next);
  };
  const kept = [];
  let skipping = false; // 除いた見出しの下の空行も除く
  lines.forEach((line, index) => {
    if (isUnused(line, index)) skipping = line.startsWith('#');
    else if (line.trim() || !skipping) {
      skipping = false;
      kept.push(line);
    }
  });
  return kept.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
}

// 説明の編集欄。メモと同じ部品（app.js の markdownEditor）に、写真の貼り付けを足す。写真は保存するまで DB に書かない
function markdownField(value) {
  const source = el('textarea', 'source');
  source.value = value;
  source.spellcheck = false;
  source.autocomplete = 'off';
  source.setAttribute('aria-label', '説明（マークダウン）');
  source.placeholder = ITEM_TEMPLATE;
  source.setSelectionRange(0, 0);
  const lines = el('div', 'source-lines');
  lines.setAttribute('aria-hidden', 'true');
  const wrap = el('div', 'source-wrap');
  wrap.append(lines, source);
  const divider = el('div', 'divider');
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', 'vertical');
  divider.setAttribute('aria-label', '領域サイズの調整');
  const preview = el('article', 'markdown preview item-body');
  const node = el('div', 'editor');
  node.append(wrap, divider, preview);
  const guide = actionButton('', () => {}, 'guide');
  const toggle = actionButton('', () => {}, 'preview-toggle');
  const diffToggle = actionButton('差分', () => {}, 'diff-toggle');
  diffToggle.title = '最後に保存した内容との違いを表示';
  const editor = markdownEditor({ editor: node, source, lines, preview, divider, guide, toggle, diffToggle, drawPreview: drawBody, savedText: () => value });
  enableHangul(source);

  const added = new Map(); // id -> data URL
  let working = 0;
  const insertImage = async (blob) => {
    if (itemEdit?.saving) return;
    working += 1;
    try {
      const data = await shrinkImage(blob);
      if (!source.isConnected) return;
      const id = crypto.randomUUID();
      added.set(id, data);
      photoCache.set(id, data); // プレビューで見せる
      replaceText(source, source.selectionStart, source.selectionEnd, `![写真](photo:${id})`);
    } catch (error) {
      toast(error.message, { error: true });
    } finally {
      working -= 1;
    }
  };
  source.addEventListener('paste', (event) => {
    const image = imageFile(event.clipboardData);
    if (!image || event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    insertImage(image);
  });
  source.addEventListener('drop', (event) => {
    const image = imageFile(event.dataTransfer);
    if (!image) return;
    event.preventDefault();
    insertImage(image);
  });

  return {
    nodes: [node, guide],
    source,
    toggle,
    diffToggle,
    editor,
    busy: () => working > 0,
    added: () => [...added].filter(([id]) => source.value.includes(id)).map(([id, data]) => ({ id, data })),
  };
}

/* 交換の時期の入力欄 */
function replaceField(entries) {
  const node = el('details', 'form-replace');
  node.open = entries.length > 0;
  const list = el('div', 'replace-rows');
  let rows = [];
  const add = (entry) => {
    const unit = el('select');
    for (const name of ReplaceCycle.UNITS) unit.append(new Option(name, name));
    unit.value = entry.unit || 'か月';
    const fields = { name: textInput(entry.name), every: textInput(entry.every == null ? '' : String(entry.every), 'number'), unit, last: textInput(entry.last, 'date') };
    fields.name.placeholder = '例: フィルター';
    fields.every.min = '1';
    fields.every.max = '999';
    fields.every.inputMode = 'numeric';
    const row = { fields, node: el('div', 'replace-row') };
    row.node.append(
      formField('交換する物', fields.name),
      formField('周期', fields.every),
      formField('単位', fields.unit),
      formField('前回の交換日', fields.last),
      actionButton('削除', async () => {
        if (!(await confirmDialog(`「${fields.name.value.trim() || '交換の時期'}」の交換の時期を削除しますか？\n「完了」を押すと確定します。`, { ok: '削除', danger: true }))) return;
        rows = rows.filter((other) => other !== row);
        row.node.remove();
      }, 'danger-text'),
    );
    rows.push(row);
    list.append(row.node);
    return row;
  };
  entries.forEach(add);
  node.append(
    el('summary', null, '🔄 交換の時期'),
    el('p', 'form-hint', '7日前から、画面の一番上でお知らせします'),
    list,
    actionButton('＋ 追加', () => add({}).fields.name.focus()),
  );
  return {
    node,
    values: () => rows.map(({ fields }) => Object.values(fields).map((field) => field.value)),
    // 保存する内容。問題があれば、その欄と理由
    read() {
      const result = [];
      for (const { fields } of rows) {
        const entry = { name: fields.name.value.trim(), every: Number(fields.every.value), unit: fields.unit.value, last: fields.last.value };
        if (!entry.name && !fields.every.value && !entry.last && !fields.every.validity.badInput) continue; // 空の行は保存しない
        if (!entry.name) return { field: fields.name, message: '「交換する物」を入力してください' };
        if (!ReplaceCycle.isEvery(entry.every)) return { field: fields.every, message: '「周期」は 1〜999 の数字で入力してください' };
        if (ReplaceCycle.parse(entry.last) === null) return { field: fields.last, message: '「前回の交換日」を入力してください' };
        result.push(entry);
      }
      return { entries: result };
    },
  };
}

function itemForm(item, isNew) {
  const form = el('form', 'item-form is-markdown');
  form.noValidate = true;
  const category = el('select');
  for (const name of new Set([...categoryNames(), NO_CAT])) category.append(new Option(name, name));
  category.value = item.category;
  const fields = { name: textInput(itemName(item) === item.id ? '' : itemName(item)), category };
  enableHangul(fields.name);
  const photo = photoField(item);
  const initialBody = isNew ? ITEM_TEMPLATE : item.body ?? '';
  const body = markdownField(initialBody);
  const shownBody = body.source.value; // 改行コードは入力欄でそろえられる
  const cycle = replaceField(item.replace || []);
  photo.listen(form);

  const text = el('div', 'form-head-fields');
  text.append(formField('名前', fields.name), formField('カテゴリ', fields.category), el('span', 'form-hint', '説明の画像は、入力欄に Ctrl+V・ドラッグで入ります'));
  const head = el('div', 'form-head');
  head.append(photo.node, text);
  form.append(head, ...body.nodes, cycle.node);

  const values = () => JSON.stringify([fields.name.value, category.value, photo.value(), body.source.value, body.busy(), cycle.values()]);

  // 入力から保存する内容を作る。問題があれば、その欄と理由を返す
  const read = () => {
    if (photo.busy() || body.busy()) return { field: photo.busy() ? photo : body.source, message: '写真を処理中です。少し待ってから保存してください' };
    const data = { ...item, name: fields.name.value.trim(), category: category.value };
    if (!data.name) return { field: fields.name, message: '名前を入力してください' };
    delete data.url; // 以前の商品ページ URL は使わない
    photo.apply(data);
    data.body = body.source.value === shownBody ? initialBody : body.source.value.trimEnd();
    if (isNew) data.body = withoutBlankTemplate(data.body);
    data.brand = brandFromBody(data.body);
    const { entries, field, message } = cycle.read();
    if (!entries) {
      cycle.node.open = true;
      return { field, message };
    }
    if (entries.length) data.replace = entries;
    else delete data.replace;
    return { data, photos: [...photo.added(), ...body.added()] };
  };
  return { form, fields, photo, values, read, body };
}

function editItem(item) {
  if (item && item.body == null) return; // 説明が届く前に保存すると、説明が消える
  const isNew = !item;
  const base = item || { id: `custom:${crypto.randomUUID()}`, category: activeRoom()?.cats[0] || (itemsState.cat === ALL_CAT || isPageCat(itemsState.cat) ? NO_CAT : itemsState.cat) };
  const { form, fields, photo, values, read, body } = itemForm(base, isNew);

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
      removeUnusedPhotos(item); // 片付けは待たない
      itemsState.selectedId = data.id;
      itemsState.showDetail = true;
      if (visibleItems().includes(data)) return;
      if (isNew) {
        // 追加した物が見える場所へ移る
        if (itemsState.cat !== ALL_CAT || itemsState.roomId) setCat(data.category);
        return;
      }
      // 見ていた一覧にとどまり、隣の物を選ぶ
      const index = before.findIndex((other) => other.id === data.id);
      itemsState.selectedId = (before[index + 1] || before[index - 1])?.id ?? null;
      itemsState.showDetail = false;
    }, isNew ? '追加しました。' : moved ? `保存しました。「${data.category}」に移動しました。` : '保存しました。');
  };

  const edit = openDetailForm({ id: base.id, form, photo, values, save, isNew, title: isNew ? '物を追加' : '編集', focus: isNew ? fields.name : body.source, body });
  if (isNew) {
    const end = ITEM_TEMPLATE.indexOf('\n'); // 名前の次は、ブランドから書ける
    body.source.setSelectionRange(end, end);
  }
}

// 編集フォームを開く（物・よごれ共通）。body（説明の編集欄）がある物は、メモと同じく画面いっぱいに出す
function openDetailForm({ id, form, photo, values, save, isNew, title, focus, body = null }) {
  const bar = el('div', body ? 'toolbar' : 'form-bar');
  const status = el('span', 'status');
  const submit = el('button', 'primary', '完了');
  submit.type = 'submit';
  submit.title = 'Ctrl+S';
  const cancel = actionButton('キャンセル', cancelItemEdit);
  cancel.title = 'Esc';
  if (body) {
    const hangul = el('button', 'hangul-toggle');
    hangul.type = 'button';
    wireHangulButton(hangul);
    bar.append(status, body.toggle, body.diffToggle, hangul);
  } else bar.append(el('h2', null, title), status);
  bar.append(cancel, submit);
  form.prepend(bar);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save();
  });
  // 1行の欄で Enter を押しただけでは保存しない（変換の確定と間違えやすい）
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') event.preventDefault();
  });

  const edit = { kind: 'item', id, isNew, node: form, markdown: Boolean(body), editor: body?.editor, status, photo, values, initial: values(), saving: false, failed: false, save };
  form.addEventListener('input', () => renderEditStatus(edit));
  // 写真の処理やボタンでの変更は input が起きないので、フォームの中身の変化でも見直す
  new MutationObserver((changes) => {
    if (changes.some((change) => !bar.contains(change.target))) renderEditStatus(edit);
  }).observe(form, { childList: true, subtree: true });
  itemEdit = edit;
  itemsState.showDetail = true;
  renderItems();
  renderHangul();
  body?.editor.refresh();
  $('items-detail').scrollTop = 0;
  focus?.focus();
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

/* 交換のお知らせ（画面の一番上の1行）。どのタブでも出す */
let noticeRows = []; // 持ち物を読み込む前に使う、交換の時期がある物だけの一覧
let noticeHidden = false;
let noticeIndex = 0; // 見ているお知らせ（急ぐ順の何件目か）
let noticeBusy = false;

const today = () => new Date().toLocaleDateString('sv-SE');
const shortDate = (date) => date.slice(5).split('-').map(Number).join('/');
const dueItems = () => ReplaceCycle.due(itemsState.listed ? itemsState.items : noticeRows, today());

// 上に出すお知らせ。交換の時期（急ぐ順）の後に、メモのバックアップ（backup.js）
const notices = () => [
  ...dueItems().map(({ item, entry, next, days }) => ({
    text: `🔔 ${itemName(item)}の${entry.name}：${ReplaceCycle.daysText(days)}（${shortDate(next)}）`,
    late: days < 0,
    done: '交換した',
    disabled: noticeBusy || itemsState.loading, // 読んでいる途中に変えると、古い内容に戻って見える
    onOpen: () => openItem(item.id),
    onDone: () => markReplaced(item, entry),
  })),
  ...(window.backupNotices?.() ?? []),
];

function resetNotices() {
  noticeRows = [];
  noticeHidden = false;
  noticeIndex = 0;
  window.resetBackup?.();
  renderNotice();
}

async function loadNotices() {
  try {
    const rows = await run(db.from('items').select('id, name:data->>name, replace:data->replace').not('data->replace', 'is', null));
    if ($('app').hidden) return; // 読んでいる間にログアウトした
    noticeRows = rows;
  } catch (error) {
    toast(`交換のお知らせを読み込めませんでした: ${error.message}`, { error: true });
  }
  renderNotice();
}

function renderNotice() {
  const rows = notices();
  noticeIndex = Math.max(0, Math.min(noticeIndex, rows.length - 1));
  const row = rows[noticeIndex];
  $('notice').hidden = noticeHidden || !row;
  $('notice').classList.toggle('is-late', Boolean(row?.late));
  $('notice-pager').hidden = rows.length < 2;
  $('notice-count').textContent = `${noticeIndex + 1}/${rows.length}`;
  $('notice-open').textContent = row?.text ?? '';
  $('notice-open').title = $('notice-open').textContent;
  $('notice-done').textContent = row?.done ?? '';
  $('notice-done').disabled = Boolean(row?.disabled);
}

// 最後の次は最初に戻る
function turnNotice(step) {
  const { length } = notices();
  if (length) noticeIndex = (noticeIndex + step + length) % length;
  renderNotice();
}

// 交換した日を今日にする。DB の新しい内容を読み、その記録だけを書き換える
async function markReplaced(item, entry) {
  if (noticeBusy || itemsState.loading) return;
  if (itemEdit?.id === item.id) {
    toast('この物は編集中です。編集画面で「前回の交換日」を変えてください', { error: true });
    return;
  }
  const date = today();
  if (!(await confirmDialog(`「${itemName(item)}」の${entry.name}を、今日（${shortDate(date)}）交換しましたか？\n前回の交換日を今日に変えます。`, { ok: '交換した' }))) return;
  noticeBusy = true;
  renderNotice();
  try {
    const [row] = await run(db.from('items').select('id, category, data').eq('id', item.id));
    const same = (other) => ['name', 'every', 'unit', 'last'].every((key) => other[key] === entry[key]);
    const index = (row?.data.replace || []).findIndex(same);
    if (index < 0) throw new Error('記録が変わっています。ページを再読み込みしてください');
    const replace = row.data.replace.map((other, i) => (i === index ? { ...other, last: date } : other));
    await runOne(db.from('items').update({ data: { ...row.data, replace }, updated_at: new Date().toISOString() }).eq('id', item.id));
    itemsState.items = itemsState.items.map((other) => (other.id === item.id ? { ...other, replace } : other));
    noticeRows = noticeRows.map((other) => (other.id === item.id ? { ...other, replace } : other));
    toast('交換日を記録しました。');
  } catch (error) {
    toast(`保存できませんでした: ${error.message}`, { error: true });
  }
  noticeBusy = false;
  renderNotice();
  if (itemsActive && !itemEdit) renderItems();
}

function replaceBox(item) {
  const box = infoBox('🔄 交換の時期');
  box.classList.add('replace-box');
  for (const entry of item.replace) {
    const next = ReplaceCycle.nextDate(entry);
    const row = el('div', 'replace-line');
    const text = el('span', null, `${entry.name}（${entry.every}${entry.unit}ごと）`);
    const when = el('span', 'replace-next', next ? `次は ${next.replaceAll('-', '/')}・${ReplaceCycle.daysText(ReplaceCycle.daysLeft(entry, today()))}` : '日付を確認してください');
    row.append(text, when, actionButton('交換した', () => markReplaced(item, entry)));
    box.append(row);
  }
  return box;
}

// ほかのタブからも「家」へ移り、データがそろってから show() で見せる
async function openHome(show) {
  if (!(await canLeave())) return;
  openItemsPanel(false);
  const loading = !itemsState.loaded && !itemsState.loading ? loadItems() : null;
  render();
  scrollActiveTab();
  await loading;
  if (itemsActive && !recipesMode()) show();
}

const openItem = (id) => openHome(() => {
  const item = itemsState.items.find((other) => other.id === id);
  if (item) openStainProduct(item);
});

$('notice-open').addEventListener('click', () => notices()[noticeIndex]?.onOpen());
$('notice-done').addEventListener('click', () => notices()[noticeIndex]?.onDone());
$('notice-prev').addEventListener('click', () => turnNotice(-1));
$('notice-next').addEventListener('click', () => turnNotice(1));
$('notice-close').addEventListener('click', () => {
  noticeHidden = true;
  renderNotice();
});
// 開いたまま日付が変わったときのため
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderNotice(); });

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
    tr.dataset.id = row.id;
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

function openSize(id) {
  setCat(SIZE_CAT);
  renderItems();
  const row = [...$('items-sizes').querySelectorAll('tr[data-id]')].find((other) => other.dataset.id === String(id));
  row?.classList.add('is-found');
  row?.scrollIntoView({ block: 'center' });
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
  if (isPageCat(name) || name === NO_CAT) return 'この名前は使えません';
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
    await relinkRooms(from, to);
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
    await relinkRooms(name);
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
// 写真を保存する。同じ id の写真は上書きする。リンクから作った写真（url つき）は、使っている所がある分だけ
async function importPhotos(photoRows, itemRows) {
  const stored = await run(db.from('items').select('id, category, data'));
  const sources = [...stored.map((row) => row.data), ...(itemRows || [])].flatMap((data) => [data, ...(data?.tips || []), ...bodyPhotoIds(data).map((id) => ({ photo_id: id }))]);
  const used = new Set(sources.flatMap((source) => [source?.photo_id, source?.image_url]).filter(Boolean));
  const rows = photoRows.filter((row) => !row.url || used.has(row.url) || used.has(row.id));
  for (let i = 0; i < rows.length; i += PHOTO_BATCH) {
    await savePhotos(rows.slice(i, i + PHOTO_BATCH));
  }
}

// DB の中のリンクを、保存した写真に置き換える。ほかの内容は変えない
async function replaceUrls(photoRows) {
  const photos = new Map(photoRows.filter((row) => row.url).map((row) => [row.url, row]));
  const now = new Date().toISOString();
  const changed = [];
  let left = 0;
  for (const row of await run(db.from('items').select('id, category, data'))) {
    if (isMetaId(row.id)) continue;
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
    else if (rows.every((row) => row?.id && 'category' in row)) itemRows = [...(itemRows || []), ...rows.map((row) => (isMetaId(row.id) || isStainId(row.id) || isRecipeId(row.id) ? row : withBody(row)))]; // items.json と stains.json を一緒に選べる
  }
  if (!itemRows && !sizeRows && !photoRows) throw new Error('items.json・stains.json・sizes.json・photos.json の形式ではありません');
  const replacing = photoRows?.some((row) => row.url);

  const stainCount = itemRows?.filter((row) => isStainId(row.id)).length;
  const recipeCount = itemRows?.filter((row) => isRecipeId(row.id)).length;
  const count = itemRows?.filter((row) => !isMetaId(row.id)).length - stainCount - recipeCount;
  const hasPlan = itemRows?.some((row) => row.id === PLAN_ID);
  const parts = [itemRows && (count || !(stainCount || recipeCount || hasPlan)) && `物 ${count}件`, stainCount && `よごれ ${stainCount}件`, recipeCount && `レシピ ${recipeCount}件`, hasPlan && '間取り', sizeRows && `サイズ ${sizeRows.length}行`, photoRows && `写真 ${photoRows.length}枚`].filter(Boolean);
  const warnings = [
    itemRows && '・同じデータは、画面で編集した内容もファイルの内容で上書きされます。',
    photoRows && '・同じ写真は、ファイルの写真で上書きされます。',
    sizeRows && '・今のサイズ表はすべてファイルの内容に置き換わります。',
    replacing && '・リンクの写真を、保存した写真に置き換えます。商品ページの URL は消えます。ほかの内容はそのままです。',
  ].filter(Boolean);
  if (!(await confirmDialog(`${parts.join('と')}を取り込みますか？\n${warnings.join('\n')}`, { ok: '取り込み', danger: true }))) return;

  // 終わるまで編集できないようにする
  Object.assign(itemsState, { loading: true, listed: false });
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
  downloadFile(name, JSON.stringify(rows, null, 1), 'application/json');
}

async function exportItems() {
  const date = new Date().toLocaleDateString('sv-SE');
  const meta = itemsState.catOrder.length ? [{ id: META_ID, category: '', order: itemsState.catOrder }] : [];
  if (itemsState.rooms.length) meta.push({ id: PLAN_ID, category: '', ...itemsState.planSize, rooms: itemsState.rooms });
  downloadJson(`items-${date}.json`, [...itemsState.items, ...[...itemsState.stains, ...itemsState.recipes].map((row) => ({ ...row, category: '' })), ...meta]);
  if (itemsState.sizes.length) downloadJson(`sizes-${date}.json`, itemsState.sizes.map(({ brand, kind, size, note }) => ({ brand, kind, size, note })));
  const ids = [...new Set([...itemsState.items, ...itemsState.stains, ...itemsState.recipes].flatMap(photoIds))];
  if (!ids.length) return;
  try {
    const photos = (await Promise.all(ids.map(async (id) => ({ id, data: await loadPhoto(id) })))).filter((photo) => photo.data);
    if (photos.length) downloadJson(`photos-${date}.json`, photos);
    if (photos.length < ids.length) toast(`見つからない写真が${ids.length - photos.length}枚ありました`, { error: true });
  } catch (error) {
    toast(`写真を書き出せませんでした: ${error.message}`, { error: true });
  }
}

$('menu-home').addEventListener('click', selectItems);
for (const id of ['plan-tab', 'items-tab', 'sizes-tab', 'stains-tab']) $(id).addEventListener('click', () => selectItemPage(id));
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
