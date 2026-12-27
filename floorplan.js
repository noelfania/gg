/* 「家」メニューの「間取り」: 部屋を四角で並べ、物のカテゴリをつなぐ
 * - データは items の特別な行 PLAN_ID の data.rooms = [{ id, name, x, y, w, h, cats: [カテゴリ名] }]
 * - 位置と大きさはマス目の数（PLAN_COLS × PLAN_ROWS）。L字の部屋は四角を2つ使う
 * - 見る画面では動かせない。編集の内容は「完了」を押したときだけ保存する */

const PLAN_COLS = 24;
const PLAN_ROWS = 18;
const PLAN_MIN = 2;

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(Number(value)) || 0));

// 枠からはみ出さない形にそろえる
function fitRoom(room) {
  const w = clampInt(room.w, PLAN_MIN, PLAN_COLS);
  const h = clampInt(room.h, PLAN_MIN, PLAN_ROWS);
  return { ...room, w, h, x: clampInt(room.x, 0, PLAN_COLS - w), y: clampInt(room.y, 0, PLAN_ROWS - h) };
}

function readRooms(data) {
  if (!Array.isArray(data?.rooms)) return [];
  return data.rooms.filter((room) => room && typeof room === 'object').map((room) => fitRoom({
    id: String(room.id || crypto.randomUUID()),
    name: String(room.name ?? ''),
    x: room.x,
    y: room.y,
    w: room.w,
    h: room.h,
    cats: Array.isArray(room.cats) ? [...new Set(room.cats.filter((name) => typeof name === 'string' && name))] : [],
  }));
}

async function saveRooms(rooms) {
  await run(db.from('items').upsert(
    { id: PLAN_ID, category: '', data: { id: PLAN_ID, category: '', rooms }, updated_at: new Date().toISOString() },
    { onConflict: 'user_id,id' },
  ));
  itemsState.rooms = rooms;
}

// カテゴリの名前の変更・削除（to が空）を、部屋のつながりにも反映する
async function relinkRooms(from, to = '') {
  if (!itemsState.rooms.some((room) => room.cats.includes(from))) return;
  await saveRooms(itemsState.rooms.map((room) => ({
    ...room,
    cats: [...new Set(room.cats.map((name) => (name === from ? to : name)).filter(Boolean))],
  })));
}

const activeRoom = () => itemsState.rooms.find((room) => room.id === itemsState.roomId) || null;

function placeRoom(node, room) {
  node.style.left = `${(room.x / PLAN_COLS) * 100}%`;
  node.style.top = `${(room.y / PLAN_ROWS) * 100}%`;
  node.style.width = `${(room.w / PLAN_COLS) * 100}%`;
  node.style.height = `${(room.h / PLAN_ROWS) * 100}%`;
}

function drawRoom(node, room, counts) {
  const count = room.cats.reduce((sum, name) => sum + (counts.get(name) || 0), 0);
  node.replaceChildren(el('span', 'plan-name', room.name || '（名前なし）'), el('span', 'plan-count', room.cats.length ? `${count}件` : 'カテゴリなし'));
  node.title = [room.name, room.cats.join('・')].filter(Boolean).join('\n');
}

/* 表示 */
function openRoom(room) {
  setCat(ALL_CAT);
  itemsState.roomId = room.id;
  itemsState.showDetail = false;
  renderItems();
}

function openPlanCategory(name) {
  setCat(name);
  itemsState.showDetail = false;
  renderItems();
}

function renderPlan() {
  const box = $('items-plan');
  if (itemEdit?.kind === 'plan') {
    if (!box.contains(itemEdit.node)) box.replaceChildren(itemEdit.node);
    return;
  }
  const { rooms } = itemsState;
  const counts = categoryCounts();
  const bar = el('div', 'toolbar');
  const edit = actionButton('編集', editPlan);
  edit.title = 'Ctrl+E';
  bar.append(el('span', 'status', rooms.length ? '部屋を押すと、そこにある物を表示します' : ''), edit);

  const body = el('div', 'plan-body');
  const canvas = el('div', 'plan-canvas');
  for (const room of rooms) {
    const node = actionButton('', () => openRoom(room), 'plan-room');
    placeRoom(node, room);
    drawRoom(node, room, counts);
    canvas.append(node);
  }
  if (!rooms.length) canvas.append(el('p', 'plan-empty', 'まだ間取りがありません。「編集」で部屋を追加してください。'));
  body.append(canvas);

  const linked = new Set(rooms.flatMap((room) => room.cats));
  const rest = categoryNames().filter((name) => !linked.has(name));
  if (rest.length) {
    const others = el('section', 'plan-rest');
    const chips = el('div', 'plan-chips');
    for (const name of rest) {
      const chip = actionButton('', () => openPlanCategory(name), 'chip');
      chip.append(el('span', null, name), el('span', 'chip-count', String(counts.get(name) || 0)));
      chips.append(chip);
    }
    others.append(el('h3', null, 'どの部屋にもないカテゴリ'), chips);
    body.append(others);
  }
  box.replaceChildren(bar, body);
}

/* 編集 */
// 空いている場所を左上から探す。なければ左上に重ねる
function freeSpot(rooms, w, h) {
  for (let y = 0; y <= PLAN_ROWS - h; y += 1) {
    for (let x = 0; x <= PLAN_COLS - w; x += 1) {
      if (!rooms.some((room) => x < room.x + room.w && room.x < x + w && y < room.y + room.h && room.y < y + h)) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

function editPlan() {
  if (itemEdit || !itemsState.loaded || itemsState.loading) return;
  let rooms = structuredClone(itemsState.rooms);
  let selectedId = null;
  const nodes = new Map(); // 部屋の id -> 要素
  const counts = categoryCounts();
  const values = () => JSON.stringify(rooms);
  const find = (id) => rooms.find((room) => room.id === id);

  const node = el('div', 'plan-edit');
  const bar = el('div', 'toolbar');
  const status = el('span', 'status');
  const canvas = el('div', 'plan-canvas is-editing');
  const side = el('section', 'plan-side');

  const change = (id, patch) => {
    const room = Object.assign(find(id), patch);
    placeRoom(nodes.get(id), room);
    drawRoom(nodes.get(id), room, counts);
    nodes.get(id).append(el('span', 'plan-handle'));
    renderEditStatus(edit);
  };
  const move = (id, box) => {
    const { x, y, w, h } = fitRoom({ ...find(id), ...box });
    const room = find(id);
    if (room.x === x && room.y === y && room.w === w && room.h === h) return;
    Object.assign(room, { x, y, w, h });
    placeRoom(nodes.get(id), room);
    renderEditStatus(edit);
  };

  const select = (id) => {
    if (selectedId === id && side.childElementCount) return;
    selectedId = id;
    for (const [key, item] of nodes) item.setAttribute('aria-pressed', String(key === id));
    drawSide();
  };

  const remove = async (id) => {
    const { name } = find(id);
    if (!(await confirmDialog(`部屋「${name || '（名前なし）'}」を間取りから削除しますか？\n物とカテゴリは消えません。「完了」を押すと確定します。`, { ok: '削除', danger: true }))) return;
    rooms = rooms.filter((room) => room.id !== id);
    nodes.get(id).remove();
    nodes.delete(id);
    select(null);
    renderEditStatus(edit);
  };

  function drawSide() {
    const room = find(selectedId);
    if (!room) {
      side.replaceChildren(el('p', 'form-hint', rooms.length ? '部屋を選ぶと、名前とカテゴリを変えられます。' : '「＋ 部屋」で部屋を追加してください。'));
      return;
    }
    const name = textInput(room.name);
    name.addEventListener('input', () => change(room.id, { name: name.value }));
    const cats = el('fieldset', 'plan-cats');
    cats.append(el('legend', 'form-label', 'この部屋にあるカテゴリ'));
    // 今はないカテゴリも、つながっていれば外せるように出す
    for (const cat of new Set([...categoryNames(), ...room.cats])) {
      const label = el('label');
      const box = textInput('', 'checkbox');
      box.checked = room.cats.includes(cat);
      box.addEventListener('change', () => {
        const others = find(room.id).cats.filter((other) => other !== cat);
        change(room.id, { cats: box.checked ? [...others, cat] : others });
      });
      label.append(box, el('span', null, cat), el('span', 'chip-count', String(counts.get(cat) || 0)));
      cats.append(label);
    }
    side.replaceChildren(formField('部屋の名前', name), cats, actionButton('この部屋を削除', () => remove(room.id), 'danger-text'));
  }

  // 指・マウスで動かす。右下のつまみは大きさを変える
  const wireDrag = (item, id) => {
    let start = null;
    item.addEventListener('pointerdown', (event) => {
      if (edit.saving || event.button > 0 || start) return;
      select(id);
      const { x, y, w, h } = find(id);
      const area = canvas.getBoundingClientRect();
      start = { pointer: event.pointerId, resize: event.target.classList.contains('plan-handle'), left: event.clientX, top: event.clientY, cellX: area.width / PLAN_COLS, cellY: area.height / PLAN_ROWS, x, y, w, h };
      item.setPointerCapture(event.pointerId);
    });
    item.addEventListener('pointermove', (event) => {
      if (!start || event.pointerId !== start.pointer || edit.saving) return;
      const dx = Math.round((event.clientX - start.left) / start.cellX);
      const dy = Math.round((event.clientY - start.top) / start.cellY);
      // 大きさを変えるときは左上を動かさない
      move(id, start.resize
        ? { w: Math.min(start.w + dx, PLAN_COLS - start.x), h: Math.min(start.h + dy, PLAN_ROWS - start.y) }
        : { x: start.x + dx, y: start.y + dy });
    });
    for (const type of ['pointerup', 'pointercancel']) item.addEventListener(type, (event) => { if (event.pointerId === start?.pointer) start = null; });
    item.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (edit.saving || event.ctrlKey || event.metaKey || event.altKey) return;
      if (step) {
        event.preventDefault();
        const room = find(id);
        move(id, event.shiftKey
          ? { w: Math.min(room.w + step[0], PLAN_COLS - room.x), h: Math.min(room.h + step[1], PLAN_ROWS - room.y) }
          : { x: room.x + step[0], y: room.y + step[1] });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select(id);
      }
    });
  };

  const addNode = (room) => {
    const item = el('div', 'plan-room');
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-pressed', 'false');
    placeRoom(item, room);
    drawRoom(item, room, counts);
    item.append(el('span', 'plan-handle'));
    wireDrag(item, room.id);
    nodes.set(room.id, item);
    canvas.append(item);
  };

  const save = () => {
    const unnamed = rooms.find((room) => !room.name.trim());
    if (unnamed) {
      toast('部屋の名前を入力してください', { error: true });
      select(unnamed.id);
      side.querySelector('input').focus();
      return undefined;
    }
    const next = rooms.map((room) => ({ ...room, name: room.name.trim() }));
    return saveEdit(edit, () => saveRooms(next), '保存しました。');
  };

  const add = actionButton('＋ 部屋', () => {
    const size = { w: 6, h: 5 };
    const room = { id: crypto.randomUUID(), name: '新しい部屋', ...freeSpot(rooms, size.w, size.h), ...size, cats: [] };
    rooms.push(room);
    addNode(room);
    select(room.id);
    side.querySelector('input').select();
    renderEditStatus(edit);
  });
  const cancel = actionButton('キャンセル', cancelItemEdit);
  cancel.title = 'Esc';
  const done = actionButton('完了', save, 'primary');
  done.title = 'Ctrl+S';
  bar.append(status, add, cancel, done);

  const body = el('div', 'plan-body');
  body.append(canvas, el('p', 'form-hint', '部屋をドラッグで移動、右下の角で大きさを変えます（キーボードは矢印キー、Shift＋矢印キー）'), side);
  node.append(bar, body);

  const edit = { kind: 'plan', id: PLAN_ID, node, status, values, initial: values(), saving: false, failed: false, save };
  rooms.forEach(addNode);
  drawSide();
  itemEdit = edit;
  renderItems();
}
