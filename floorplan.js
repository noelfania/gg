/* 「家」メニューの「間取り」: 部屋を四角で並べ、物のカテゴリをつなぐ
 * - データは items の特別な行 PLAN_ID の data = { cols, lines, rooms: [{ id, name, x, y, w, h, more: [{ x, y, w, h }], cats: [カテゴリ名] }] }
 * - 位置と大きさはマス目の数。cols × lines が間取りの広さで、なければ PLAN_SIZE（items.js）
 * - L字などの部屋は、more に四角を足して作る。つながった四角は、外側の線だけの1つの形に見せる
 * - 見る画面では動かせない。編集の内容は「完了」を押したときだけ保存する */

const PLAN_MIN = 2; // 四角の1辺
const PLAN_SIDE_MIN = 10; // 間取りの1辺
const PLAN_SIDE_MAX = 40;

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(Number(value)) || 0));

function planSize(data) {
  const side = (key) => (Number.isFinite(data?.[key]) ? clampInt(data[key], PLAN_SIDE_MIN, PLAN_SIDE_MAX) : PLAN_SIZE[key]);
  return { cols: side('cols'), lines: side('lines') };
}

// 枠からはみ出さない四角にそろえる
function fitBox(box, size) {
  const w = clampInt(box.w, PLAN_MIN, size.cols);
  const h = clampInt(box.h, PLAN_MIN, size.lines);
  return { x: clampInt(box.x, 0, size.cols - w), y: clampInt(box.y, 0, size.lines - h), w, h };
}

function readRooms(data) {
  if (!Array.isArray(data?.rooms)) return [];
  const size = planSize(data);
  return data.rooms.filter((room) => room && typeof room === 'object').map((room) => {
    const more = (Array.isArray(room.more) ? room.more : []).filter((box) => box && typeof box === 'object').map((box) => fitBox(box, size));
    return {
      id: String(room.id || crypto.randomUUID()),
      name: String(room.name ?? ''),
      ...fitBox(room, size),
      ...(more.length && { more }),
      cats: Array.isArray(room.cats) ? [...new Set(room.cats.filter((name) => typeof name === 'string' && name))] : [],
    };
  });
}

async function saveRooms(rooms, size = itemsState.planSize) {
  await run(db.from('items').upsert(
    { id: PLAN_ID, category: '', data: { id: PLAN_ID, category: '', ...size, rooms }, updated_at: new Date().toISOString() },
    { onConflict: 'user_id,id' },
  ));
  Object.assign(itemsState, { rooms, planSize: size });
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

/* 部屋の形 */
const roomBoxes = (room) => [room, ...(room.more || [])].map(({ x, y, w, h }) => ({ x, y, w, h }));

function boundsOf(boxes) {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) - x, h: Math.max(...boxes.map((box) => box.y + box.h)) - y };
}

// 2つの四角の重なり。0 は辺か角が接している、負の数は離れている
const overlapX = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
const overlapY = (a, b) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
const isOverlapping = (a, b) => overlapX(a, b) > 0 && overlapY(a, b) > 0;
const isJoined = (a, b) => Math.min(overlapX(a, b), overlapY(a, b)) >= 0 && Math.max(overlapX(a, b), overlapY(a, b)) > 0; // 角だけの接触は含めない

function isOneShape(boxes) {
  const rest = boxes.slice(1);
  const reached = [boxes[0]];
  for (const box of reached) {
    for (let i = rest.length - 1; i >= 0; i -= 1) if (isJoined(box, rest[i])) reached.push(...rest.splice(i, 1));
  }
  return !rest.length;
}

// 四角を合わせた形の、外側の線だけの SVG パス。origin からのマス目で表す
function outlinePath(boxes, origin) {
  const inside = (x, y) => boxes.some((box) => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h);
  const lines = [];
  // 中と外が切り替わるところを、続く限り1本の線にする
  const trace = (length, isEdge, draw) => {
    for (let i = 0; i < length; i += 1) {
      const start = i;
      while (i < length && isEdge(i)) i += 1;
      if (i > start) lines.push(draw(start, i));
    }
  };
  const { x: left, y: top, w, h } = origin;
  for (let y = 0; y <= h; y += 1) trace(w, (x) => inside(left + x, top + y - 1) !== inside(left + x, top + y), (from, to) => `M${from} ${y}H${to}`);
  for (let x = 0; x <= w; x += 1) trace(h, (y) => inside(left + x - 1, top + y) !== inside(left + x, top + y), (from, to) => `M${x} ${from}V${to}`);
  return lines.join('');
}

function svgNode(tag, className) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  node.setAttribute('class', className);
  return node;
}

// 部屋の中身を作る。編集中は四角ごとに大きさのつまみ、足した四角には動かすつまみを付ける
function buildRoom(node, room, editing = false) {
  const shape = svgNode('svg', 'plan-shape');
  shape.setAttribute('preserveAspectRatio', 'none');
  shape.setAttribute('aria-hidden', 'true');
  shape.append(svgNode('path', 'plan-fill'), svgNode('path', 'plan-edge'));
  const label = el('span', 'plan-label');
  label.append(el('span', 'plan-name'), el('span', 'plan-count'));
  node.replaceChildren(shape, label);
  if (!editing) return;
  roomBoxes(room).forEach((box, index) => {
    const handle = el('span', 'plan-handle');
    handle.dataset.box = index;
    node.append(handle);
    if (!index) return;
    const grip = el('span', 'plan-grip', '✥');
    grip.dataset.box = index;
    grip.tabIndex = 0;
    grip.setAttribute('role', 'button');
    grip.setAttribute('aria-label', `四角${index + 1}だけを動かす`);
    grip.title = '四角だけを動かす';
    node.append(grip);
  });
}

// 動かしている間も呼ぶので、要素は作り直さない
function placeRoom(node, room, size) {
  const boxes = roomBoxes(room);
  const bounds = boundsOf(boxes);
  const percent = (value, whole) => `${(value / whole) * 100}%`;
  node.style.left = percent(bounds.x, size.cols);
  node.style.top = percent(bounds.y, size.lines);
  node.style.width = percent(bounds.w, size.cols);
  node.style.height = percent(bounds.h, size.lines);
  node.querySelector('.plan-shape').setAttribute('viewBox', `0 0 ${bounds.w} ${bounds.h}`);
  node.querySelector('.plan-fill').setAttribute('d', boxes.map((box) => `M${box.x - bounds.x} ${box.y - bounds.y}h${box.w}v${box.h}h${-box.w}z`).join(''));
  node.querySelector('.plan-edge').setAttribute('d', outlinePath(boxes, bounds));
  const largest = boxes.reduce((best, box) => (box.w * box.h > best.w * best.h ? box : best));
  const label = node.querySelector('.plan-label');
  label.style.left = percent(largest.x - bounds.x, bounds.w);
  label.style.top = percent(largest.y - bounds.y, bounds.h);
  label.style.width = percent(largest.w, bounds.w);
  label.style.height = percent(largest.h, bounds.h);
  for (const knob of node.querySelectorAll('[data-box]')) {
    const box = boxes[knob.dataset.box];
    const corner = knob.classList.contains('plan-handle') ? { x: box.x + box.w, y: box.y + box.h } : box;
    knob.style.left = percent(corner.x - bounds.x, bounds.w);
    knob.style.top = percent(corner.y - bounds.y, bounds.h);
  }
}

function labelRoom(node, room, counts) {
  const count = room.cats.reduce((sum, name) => sum + (counts.get(name) || 0), 0);
  node.querySelector('.plan-name').textContent = room.name || '（名前なし）';
  node.querySelector('.plan-count').textContent = room.cats.length ? `${count}件` : 'カテゴリなし';
  node.title = [room.name, room.cats.join('・')].filter(Boolean).join('\n');
}

function roomNode(room) {
  const node = el('div', 'plan-room');
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  node.dataset.id = room.id;
  return node;
}

function sizeCanvas(canvas, size) {
  canvas.style.aspectRatio = `${size.cols} / ${size.lines}`;
  canvas.style.setProperty('--plan-cols', size.cols);
  canvas.style.setProperty('--plan-lines', size.lines);
}

/* 表示 */
// カテゴリが1つだけの部屋は、そのカテゴリを開く（部屋とカテゴリのチップが同じ内容で並ばないように）
function openRoom(room) {
  if (room.cats.length === 1 && categoryNames().includes(room.cats[0])) {
    openPlanCategory(room.cats[0]);
    return;
  }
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
  const { rooms, planSize: size } = itemsState;
  const counts = categoryCounts();
  const bar = el('div', 'toolbar');
  const edit = actionButton('編集', editPlan);
  edit.title = 'Ctrl+E';
  bar.append(el('span', 'status', rooms.length ? '部屋を押すと、そこにある物を表示します' : ''), edit);

  const body = el('div', 'plan-body');
  const canvas = el('div', 'plan-canvas');
  sizeCanvas(canvas, size);
  for (const room of rooms) {
    const node = roomNode(room);
    buildRoom(node, room);
    placeRoom(node, room, size);
    labelRoom(node, room, counts);
    node.addEventListener('click', () => openRoom(room));
    node.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openRoom(room);
    });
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
// 空いている場所を左上から探す。accept で場所を絞れる。なければ null
function freeSpot(rooms, size, w, h, accept = () => true) {
  const taken = rooms.flatMap(roomBoxes);
  for (let y = 0; y <= size.lines - h; y += 1) {
    for (let x = 0; x <= size.cols - w; x += 1) {
      const box = { x, y, w, h };
      if (!taken.some((other) => isOverlapping(box, other)) && accept(box)) return box;
    }
  }
  return null;
}

function editPlan() {
  if (itemEdit || !itemsState.loaded || itemsState.loading) return;
  let rooms = structuredClone(itemsState.rooms);
  const size = { ...itemsState.planSize };
  let selectedId = null;
  const nodes = new Map(); // 部屋の id -> 要素
  const counts = categoryCounts();
  const values = () => JSON.stringify({ size, rooms });
  const find = (id) => rooms.find((room) => room.id === id);

  const node = el('div', 'plan-edit');
  const bar = el('div', 'toolbar');
  const status = el('span', 'status');
  const canvas = el('div', 'plan-canvas is-editing');
  const side = el('section', 'plan-side');

  const change = (id, patch) => {
    labelRoom(nodes.get(id), Object.assign(find(id), patch), counts);
    renderEditStatus(edit);
  };
  const setBoxes = (id, boxes) => {
    const room = find(id);
    if (JSON.stringify(boxes) === JSON.stringify(roomBoxes(room))) return;
    Object.assign(room, boxes[0]);
    if (boxes.length > 1) room.more = boxes.slice(1);
    else delete room.more;
    placeRoom(nodes.get(id), room, size);
    renderEditStatus(edit);
  };
  // from は動かし始めたときの四角。枠の外には出さない
  const moveAll = (id, from, dx, dy) => {
    const { x, y, w, h } = boundsOf(from);
    const left = clampInt(dx, -x, size.cols - x - w);
    const down = clampInt(dy, -y, size.lines - y - h);
    setBoxes(id, from.map((box) => ({ ...box, x: box.x + left, y: box.y + down })));
  };
  const moveBox = (id, from, index, dx, dy) => {
    setBoxes(id, from.map((box, i) => (i === index ? fitBox({ ...box, x: box.x + dx, y: box.y + dy }, size) : box)));
  };
  // 大きさを変えるときは左上を動かさない
  const resizeBox = (id, from, index, dx, dy) => {
    setBoxes(id, from.map((box, i) => (i === index
      ? { ...box, w: clampInt(box.w + dx, PLAN_MIN, size.cols - box.x), h: clampInt(box.h + dy, PLAN_MIN, size.lines - box.y) }
      : box)));
  };

  const drawRoom = (id) => {
    const room = find(id);
    buildRoom(nodes.get(id), room, true);
    placeRoom(nodes.get(id), room, size);
    labelRoom(nodes.get(id), room, counts);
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
    drawSize();
    renderEditStatus(edit);
  };

  const addBox = (id) => {
    if (edit.saving) return;
    const room = find(id);
    const boxes = roomBoxes(room);
    const beside = (box) => boxes.some((other) => isJoined(box, other));
    // 部屋の隣に空きがなければ、部屋の左上に重ねて置く
    const box = freeSpot(rooms, size, 3, 3, beside) || freeSpot(rooms, size, PLAN_MIN, PLAN_MIN, beside) || fitBox({ ...boxes[0], w: 3, h: 3 }, size);
    room.more = [...(room.more || []), box];
    drawRoom(id);
    drawSide();
    drawSize();
    renderEditStatus(edit);
  };

  const removeBox = async (id, index) => {
    const { name } = find(id);
    if (!(await confirmDialog(`部屋「${name || '（名前なし）'}」の四角${index + 1}を削除しますか？\n「完了」を押すと確定します。`, { ok: '削除', danger: true }))) return;
    const room = find(id);
    room.more = room.more.filter((box, i) => i !== index - 1);
    if (!room.more.length) delete room.more;
    drawRoom(id);
    drawSide();
    drawSize();
    renderEditStatus(edit);
  };

  function drawSide() {
    const room = find(selectedId);
    if (!room) {
      side.replaceChildren(el('p', 'form-hint', rooms.length ? '部屋を選ぶと、名前・形・カテゴリを変えられます。' : '「＋ 部屋」で部屋を追加してください。'));
      return;
    }
    const name = textInput(room.name);
    name.addEventListener('input', () => change(room.id, { name: name.value }));

    const shape = el('div', 'plan-boxes');
    const addButton = actionButton('＋ 四角', () => addBox(room.id));
    shape.append(el('span', 'form-label', '部屋の形'), addButton);
    (room.more || []).forEach((box, i) => {
      const row = el('span', 'plan-box');
      const button = actionButton('削除', () => removeBox(room.id, i + 1), 'danger-text');
      button.setAttribute('aria-label', `四角${i + 2}を削除`);
      row.append(el('span', null, `四角${i + 2}`), button);
      shape.append(row);
    });
    shape.append(el('p', 'form-hint', room.more ? '✥ をドラッグすると、その四角だけを動かせます。' : '四角を足すと、L字の部屋を作れます。'));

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
    side.replaceChildren(formField('部屋の名前', name), shape, cats, actionButton('この部屋を削除', () => remove(room.id), 'danger-text'));
  }

  /* 間取りの広さ。上と左に増やすときは、全部の部屋を同じだけずらす */
  const sizeBox = el('div', 'plan-size');
  const sizeText = el('span', 'plan-size-text');
  const sizeButtons = [];
  // 部屋がある列・行は減らせない
  const canResize = ({ key, start }, step) => {
    if (step > 0) return size[key] < PLAN_SIDE_MAX;
    if (size[key] <= PLAN_SIDE_MIN) return false;
    const [at, length] = key === 'cols' ? ['x', 'w'] : ['y', 'h'];
    return rooms.flatMap(roomBoxes).every((box) => (start ? box[at] > 0 : box[at] + box[length] < size[key]));
  };
  function drawSize() {
    sizeText.textContent = `横${size.cols} × 縦${size.lines}`;
    for (const { button, edge, step } of sizeButtons) button.disabled = !canResize(edge, step);
  }
  const changeSize = (edge, step) => {
    if (edit.saving || !canResize(edge, step)) return;
    size[edge.key] += step;
    if (edge.start) {
      const at = edge.key === 'cols' ? 'x' : 'y';
      for (const room of rooms) for (const box of [room, ...(room.more || [])]) box[at] += step;
    }
    sizeCanvas(canvas, size);
    for (const room of rooms) placeRoom(nodes.get(room.id), room, size);
    drawSize();
    renderEditStatus(edit);
  };
  sizeBox.append(el('span', 'form-label', '間取りの広さ'), sizeText);
  for (const edge of [{ name: '上', key: 'lines', start: true }, { name: '下', key: 'lines' }, { name: '左', key: 'cols', start: true }, { name: '右', key: 'cols' }]) {
    const group = el('span', 'plan-size-edge');
    group.append(el('span', null, edge.name));
    for (const [text, step, verb] of [['−', -1, '減らす'], ['＋', 1, '増やす']]) {
      const button = actionButton(text, () => changeSize(edge, step));
      button.setAttribute('aria-label', `${edge.name}を1マス${verb}`);
      sizeButtons.push({ button, edge, step });
      group.append(button);
    }
    sizeBox.append(group);
  }

  // 指・マウスで動かす。右下のつまみは大きさを変え、足した四角の左上のつまみはその四角だけを動かす
  const wireDrag = (item, id) => {
    let start = null;
    item.addEventListener('pointerdown', (event) => {
      if (edit.saving || event.button > 0 || start) return;
      select(id);
      const area = canvas.getBoundingClientRect();
      const knob = event.target.closest?.('[data-box]');
      const act = !knob ? moveAll : (knob.classList.contains('plan-handle') ? resizeBox : moveBox);
      start = { pointer: event.pointerId, act, index: knob ? [Number(knob.dataset.box)] : [], from: roomBoxes(find(id)), left: event.clientX, top: event.clientY, cellX: area.width / size.cols, cellY: area.height / size.lines };
      item.setPointerCapture(event.pointerId);
    });
    item.addEventListener('pointermove', (event) => {
      if (!start || event.pointerId !== start.pointer || edit.saving) return;
      const dx = Math.round((event.clientX - start.left) / start.cellX);
      const dy = Math.round((event.clientY - start.top) / start.cellY);
      start.act(id, start.from, ...start.index, dx, dy);
    });
    for (const type of ['pointerup', 'pointercancel']) {
      item.addEventListener(type, (event) => {
        if (event.pointerId !== start?.pointer) return;
        start = null;
        drawSize();
      });
    }
    item.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (edit.saving || event.ctrlKey || event.metaKey || event.altKey) return;
      if (step) {
        event.preventDefault();
        const from = roomBoxes(find(id));
        const index = Number(event.target.dataset.box || 0);
        if (event.shiftKey) resizeBox(id, from, index, ...step);
        else if (index) moveBox(id, from, index, ...step);
        else moveAll(id, from, ...step);
        drawSize();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select(id);
      }
    });
  };

  const addNode = (room) => {
    const item = roomNode(room);
    item.setAttribute('aria-pressed', 'false');
    nodes.set(room.id, item);
    drawRoom(room.id);
    wireDrag(item, room.id);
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
    const split = rooms.find((room) => !isOneShape(roomBoxes(room)));
    if (split) {
      toast(`部屋「${split.name.trim()}」の四角が離れています。辺をつなげてください`, { error: true });
      select(split.id);
      return undefined;
    }
    const next = rooms.map((room) => ({ ...room, name: room.name.trim() }));
    return saveEdit(edit, () => saveRooms(next, { ...size }), '保存しました。');
  };

  const add = actionButton('＋ 部屋', () => {
    const [w, h] = [6, 5];
    const room = { id: crypto.randomUUID(), name: '新しい部屋', ...(freeSpot(rooms, size, w, h) || { x: 0, y: 0, w, h }), cats: [] };
    rooms.push(room);
    addNode(room);
    select(room.id);
    drawSize();
    side.querySelector('input').select();
    renderEditStatus(edit);
  });
  const cancel = actionButton('キャンセル', cancelItemEdit);
  cancel.title = 'Esc';
  const done = actionButton('完了', save, 'primary');
  done.title = 'Ctrl+S';
  bar.append(status, add, cancel, done);

  const body = el('div', 'plan-body');
  body.append(canvas, el('p', 'form-hint', '部屋をドラッグで移動、右下の角で大きさを変えます（キーボードは矢印キー、Shift＋矢印キー）'), sizeBox, side);
  node.append(bar, body);

  const edit = { kind: 'plan', id: PLAN_ID, node, status, values, initial: values(), saving: false, failed: false, save };
  sizeCanvas(canvas, size);
  rooms.forEach(addNode);
  drawSide();
  drawSize();
  itemEdit = edit;
  renderItems();
}
