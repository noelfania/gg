/* 「家」メニューの「間取り」: 部屋をマス目に塗って並べ、物のカテゴリをつなぐ
 * - データは items の特別な行 PLAN_ID の data = { cols, lines, rooms: [{ id, name, x, y, w, h, more: [{ x, y, w, h }], cats: [カテゴリ名] }] }
 * - 位置と大きさはマス目の数。cols × lines が間取りの広さで、なければ PLAN_SIZE（items.js）
 * - 1マスは1つの部屋だけのもの。編集中はマスごとに部屋の id を持ち（cells）、保存するときに四角に分ける（1つ目が x〜h、残りが more）
 * - 四角が重なっているデータは、小さい部屋を上にして読む
 * - 見る画面では動かせない。編集の内容は「完了」を押したときだけ保存する */

const PLAN_SIDE_MIN = 10; // 間取りの1辺
const PLAN_SIDE_MAX = 40;

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(Number(value)) || 0));

function planSize(data) {
  const side = (key) => (Number.isFinite(data?.[key]) ? clampInt(data[key], PLAN_SIDE_MIN, PLAN_SIDE_MAX) : PLAN_SIZE[key]);
  return { cols: side('cols'), lines: side('lines') };
}

// 枠からはみ出さない四角にそろえる
function fitBox(box, size) {
  const w = clampInt(box.w, 1, size.cols);
  const h = clampInt(box.h, 1, size.lines);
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

/* マス目。cells[y * cols + x] は部屋の id、どの部屋でもないマスは null */
function cellsOf(rooms, size) {
  const areas = rooms.map((room) => {
    const area = new Set();
    for (const box of roomBoxes(room)) {
      for (let y = box.y; y < box.y + box.h; y += 1) for (let x = box.x; x < box.x + box.w; x += 1) area.add(y * size.cols + x);
    }
    return { id: room.id, area };
  });
  const cells = Array(size.cols * size.lines).fill(null);
  // 大きい部屋から塗り、小さい部屋を上に残す
  for (const { id, area } of areas.sort((a, b) => b.area.size - a.area.size)) for (const at of area) cells[at] = id;
  return cells;
}

// id のマスだけでできた、いちばん大きい四角。なければ null
function largestBox(cells, size, id) {
  const heights = Array(size.cols).fill(0); // その行から上に続くマスの数
  let best = null;
  for (let y = 0; y < size.lines; y += 1) {
    for (let x = 0; x < size.cols; x += 1) heights[x] = cells[y * size.cols + x] === id ? heights[x] + 1 : 0;
    for (let right = 0; right < size.cols; right += 1) {
      let h = heights[right];
      for (let left = right; left >= 0 && heights[left]; left -= 1) {
        h = Math.min(h, heights[left]);
        const w = right - left + 1;
        if (!best || w * h > best.w * best.h) best = { x: left, y: y - h + 1, w, h };
      }
    }
  }
  return best;
}

// 部屋のマスを、重ならない四角に分ける。大きい順
function boxesOf(cells, size, id) {
  const rest = [...cells];
  const boxes = [];
  for (let box = largestBox(rest, size, id); box; box = largestBox(rest, size, id)) {
    boxes.push(box);
    for (let y = box.y; y < box.y + box.h; y += 1) rest.fill(null, y * size.cols + box.x, y * size.cols + box.x + box.w);
  }
  return boxes;
}

function withBoxes({ id, name, cats }, [first, ...more]) {
  return { id, name, ...first, ...(more.length && { more }), cats };
}

// 重なりをなくした部屋。マスが残らない部屋は元の形のまま、いちばん下に置く
function flatRooms(rooms, size) {
  const cells = cellsOf(rooms, size);
  const covered = [];
  const shown = [];
  for (const room of rooms) {
    const boxes = boxesOf(cells, size, room.id);
    if (boxes.length) shown.push(withBoxes(room, boxes));
    else covered.push(room);
  }
  return [...covered, ...shown];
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

const percent = (value, whole) => `${(value / whole) * 100}%`;

function placeBox(node, box, whole) {
  node.style.left = percent(box.x, whole.w);
  node.style.top = percent(box.y, whole.h);
  node.style.width = percent(box.w, whole.w);
  node.style.height = percent(box.h, whole.h);
}

// 名前はいちばん大きい四角の中に出す
function drawRoom(node, room, size) {
  const boxes = roomBoxes(room);
  const bounds = boundsOf(boxes);
  const shape = svgNode('svg', 'plan-shape');
  shape.setAttribute('viewBox', `0 0 ${bounds.w} ${bounds.h}`);
  shape.setAttribute('preserveAspectRatio', 'none');
  shape.setAttribute('aria-hidden', 'true');
  const fill = svgNode('path', 'plan-fill');
  fill.setAttribute('d', boxes.map((box) => `M${box.x - bounds.x} ${box.y - bounds.y}h${box.w}v${box.h}h${-box.w}z`).join(''));
  const edge = svgNode('path', 'plan-edge');
  edge.setAttribute('d', outlinePath(boxes, bounds));
  shape.append(fill, edge);
  const label = el('span', 'plan-label');
  label.append(el('span', 'plan-name'), el('span', 'plan-count'));
  const largest = boxes.reduce((best, box) => (box.w * box.h > best.w * best.h ? box : best));
  placeBox(label, { ...largest, x: largest.x - bounds.x, y: largest.y - bounds.y }, bounds);
  placeBox(node, bounds, { w: size.cols, h: size.lines });
  node.replaceChildren(shape, label);
}

function labelRoom(node, room, counts) {
  const count = room.cats.reduce((sum, name) => sum + (counts.get(name) || 0), 0);
  node.querySelector('.plan-name').textContent = room.name || '（名前なし）';
  node.querySelector('.plan-count').textContent = room.cats.length ? `${count}件` : 'カテゴリなし';
  node.title = [room.name, room.cats.join('・')].filter(Boolean).join('\n');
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
  for (const room of flatRooms(rooms, size)) {
    const node = el('div', 'plan-room');
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.dataset.id = room.id;
    drawRoom(node, room, size);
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
function editPlan() {
  if (itemEdit || !itemsState.loaded || itemsState.loading) return;
  let size = { ...itemsState.planSize };
  let cells = cellsOf(itemsState.rooms, size);
  let rooms = itemsState.rooms.map(({ id, name, cats }) => ({ id, name, cats }));
  let selectedId = null;
  let erasing = false; // タッチ用の「消す」
  const undoList = [];
  const counts = categoryCounts();
  const values = () => JSON.stringify({ size, rooms, cells });
  const find = (id) => rooms.find((room) => room.id === id);
  const shownName = (room) => room.name.trim() || '（名前なし）';

  const node = el('div', 'plan-edit');
  const bar = el('div', 'toolbar');
  const status = el('span', 'status');
  const canvas = el('div', 'plan-canvas is-editing');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', '間取りのマス目。矢印キーで動かし、Shift＋矢印キーで範囲を広げ、Enter で塗り、Delete で消します');
  const list = el('div', 'plan-chips');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '部屋');
  const side = el('section', 'plan-side');
  const rangeBox = el('div', 'plan-range');
  const rangeText = el('span');
  rangeBox.append(rangeText);
  rangeBox.hidden = true;

  /* 描く */
  function drawCanvas() {
    sizeCanvas(canvas, size);
    const nodes = [];
    for (const room of rooms) {
      const boxes = boxesOf(cells, size, room.id);
      if (!boxes.length) continue;
      const item = el('div', `plan-room${room.id === selectedId ? ' is-selected' : ''}`);
      item.dataset.id = room.id;
      drawRoom(item, withBoxes(room, boxes), size);
      labelRoom(item, room, counts);
      nodes.push(item);
    }
    canvas.replaceChildren(...nodes, rangeBox);
  }

  function drawList() {
    const painted = new Set(cells);
    const focused = [...list.children].indexOf(document.activeElement);
    list.replaceChildren(...rooms.map((room) => {
      const chip = actionButton('', () => select(room.id), 'chip');
      chip.setAttribute('aria-pressed', String(room.id === selectedId));
      chip.append(el('span', null, shownName(room)));
      if (!painted.has(room.id)) chip.append(el('span', 'chip-count', '未塗り'));
      return chip;
    }));
    if (focused >= 0) list.children[focused]?.focus();
  }

  function drawSide() {
    const room = find(selectedId);
    if (!room) {
      side.replaceChildren(el('p', 'form-hint', rooms.length ? '部屋を選ぶと、名前とカテゴリを変えられます。' : '「＋ 部屋」で部屋を追加してください。'));
      return;
    }
    const change = (patch) => {
      Object.assign(room, patch);
      drawList();
      drawCanvas();
      renderEditStatus(edit);
    };
    const name = textInput(room.name);
    name.addEventListener('input', () => change({ name: name.value }));

    const cats = el('fieldset', 'plan-cats');
    cats.append(el('legend', 'form-label', 'この部屋にあるカテゴリ'));
    // 今はないカテゴリも、つながっていれば外せるように出す
    for (const cat of new Set([...categoryNames(), ...room.cats])) {
      const label = el('label');
      const box = textInput('', 'checkbox');
      box.checked = room.cats.includes(cat);
      box.addEventListener('change', () => {
        const others = room.cats.filter((other) => other !== cat);
        change({ cats: box.checked ? [...others, cat] : others });
      });
      label.append(box, el('span', null, cat), el('span', 'chip-count', String(counts.get(cat) || 0)));
      cats.append(label);
    }
    side.replaceChildren(formField('部屋の名前', name), cats, actionButton('この部屋を削除', () => remove(room), 'danger-text'));
  }

  function select(id) {
    if (selectedId === id) return;
    selectedId = id;
    drawList();
    drawCanvas();
    drawSide();
  }

  const redraw = () => {
    drawList();
    drawCanvas();
    drawSize();
    undo.disabled = !undoList.length;
    renderEditStatus(edit);
  };

  /* 変更と「元に戻す」。部屋の名前とカテゴリは、戻しても入力したまま残す */
  const update = (next) => {
    undoList.push({ size, cells, rooms });
    ({ size, cells, rooms } = { size, cells, rooms, ...next });
    redraw();
  };
  const undo = actionButton('元に戻す', () => {
    if (edit.saving || !undoList.length) return;
    stopDrag();
    showRange(null);
    ({ size, cells, rooms } = undoList.pop());
    if (!find(selectedId)) selectedId = null;
    redraw();
    drawSide();
  });
  undo.title = 'Ctrl+Z';

  const remove = async (room) => {
    if (!(await confirmDialog(`部屋「${shownName(room)}」を間取りから削除しますか？\n物とカテゴリは消えません。「完了」を押すと確定します。`, { ok: '削除', danger: true }))) return;
    selectedId = null;
    update({ rooms: rooms.filter((other) => other !== room), cells: cells.map((id) => (id === room.id ? null : id)) });
    drawSide();
  };

  /* 塗る・消す。範囲は from と to のマスを角にした四角 */
  const cellAt = ({ x, y }) => cells[y * size.cols + x];
  const spanOf = ({ from, to }) => ({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(from.x - to.x) + 1, h: Math.abs(from.y - to.y) + 1 });

  function showRange(range, erase = false) {
    rangeBox.hidden = !range;
    if (!range) return;
    const span = spanOf(range);
    placeBox(rangeBox, span, { w: size.cols, h: size.lines });
    rangeBox.classList.toggle('is-erase', erase);
    rangeText.textContent = `${span.w}×${span.h}`;
  }

  // 範囲のうち、accept が true のマスを id にする
  const fillRange = (range, id, accept = () => true) => {
    const { x, y, w, h } = spanOf(range);
    const next = cells.map((old, at) => {
      const [cx, cy] = [at % size.cols, Math.floor(at / size.cols)];
      return cx >= x && cx < x + w && cy >= y && cy < y + h && accept(old) ? id : old;
    });
    if (next.some((id2, at) => id2 !== cells[at])) update({ cells: next });
  };
  // 部屋を選んでいなければ、始めたマスの部屋を塗り広げる
  const paint = (range) => {
    if (!selectedId) select(cellAt(range.from));
    if (selectedId) fillRange(range, selectedId);
    else toast(rooms.length ? '先に、塗る部屋を選んでください' : '先に「＋ 部屋」で部屋を追加してください', { error: true });
  };
  // 始めたマスの部屋だけを消す。範囲に入った隣の部屋は残す
  const erase = (range) => {
    const target = cellAt(range.from);
    if (target) fillRange(range, null, (id) => id === target);
  };

  /* 指・マウス。左は塗る、右は消す。1マスだけ押したときは、そこにある部屋を選ぶ */
  let drag = null;
  let cursor = { x: 0, y: 0 }; // 矢印キーで動かすマス
  let anchor = cursor;
  const pointOf = (event) => {
    const area = canvas.getBoundingClientRect();
    return {
      x: clampInt(Math.floor(((event.clientX - area.left) / area.width) * size.cols), 0, size.cols - 1),
      y: clampInt(Math.floor(((event.clientY - area.top) / area.height) * size.lines), 0, size.lines - 1),
    };
  };
  // 右ドラッグを枠の外で離しても、ブラウザのメニューを出さない
  const blockMenu = (event) => event.preventDefault();
  function stopDrag() {
    if (!drag) return;
    drag = null;
    showRange(null);
    setTimeout(() => { if (!drag) window.removeEventListener('contextmenu', blockMenu, true); }, 100);
  }
  canvas.addEventListener('contextmenu', blockMenu);
  canvas.addEventListener('pointerdown', (event) => {
    if (edit.saving || drag || ![0, 2].includes(event.button)) return;
    const from = pointOf(event);
    cursor = from;
    anchor = from;
    drag = { pointer: event.pointerId, from, to: from, erase: event.button === 2 || erasing };
    window.addEventListener('contextmenu', blockMenu, true);
    canvas.setPointerCapture(event.pointerId);
    showRange(drag, drag.erase);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag?.pointer) return;
    drag.to = pointOf(event);
    showRange(drag, drag.erase);
  });
  canvas.addEventListener('pointerup', (event) => {
    if (event.pointerId !== drag?.pointer) return;
    const range = drag;
    stopDrag();
    if (edit.saving) return;
    const { w, h } = spanOf(range);
    if (range.erase) erase(range);
    else if (w * h === 1 && cellAt(range.from)) select(cellAt(range.from));
    else paint(range);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, (event) => { if (event.pointerId === drag?.pointer) stopDrag(); });
  }

  /* キーボード */
  canvas.addEventListener('blur', () => { if (!drag) showRange(null); });
  canvas.addEventListener('keydown', (event) => {
    if (drag && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      stopDrag();
      return;
    }
    if (edit.saving || drag || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const act = { Enter: paint, ' ': paint, Delete: erase, Backspace: erase }[event.key];
    if (!step && !act) return;
    event.preventDefault();
    if (step) {
      cursor = { x: clampInt(cursor.x + step[0], 0, size.cols - 1), y: clampInt(cursor.y + step[1], 0, size.lines - 1) };
      if (!event.shiftKey) anchor = cursor;
    } else act({ from: anchor, to: cursor });
    showRange({ from: anchor, to: cursor });
  });
  node.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z' || event.target.matches('input')) return;
    event.preventDefault();
    undo.click();
  });

  /* 間取りの広さ。上と左に増やすときは、全部の部屋を同じだけずらす */
  const sizeBox = el('div', 'plan-size');
  const sizeText = el('span', 'plan-size-text');
  const sizeButtons = [];
  // 部屋がある列・行は減らせない
  const canResize = ({ key, start }, step) => {
    if (step > 0) return size[key] < PLAN_SIDE_MAX;
    if (size[key] <= PLAN_SIDE_MIN) return false;
    const line = start ? 0 : size[key] - 1;
    return cells.every((id, at) => !id || (key === 'cols' ? at % size.cols : Math.floor(at / size.cols)) !== line);
  };
  function drawSize() {
    sizeText.textContent = `横${size.cols} × 縦${size.lines}`;
    for (const { button, edge, step } of sizeButtons) button.disabled = !canResize(edge, step);
  }
  const changeSize = (edge, step) => {
    if (edit.saving || !canResize(edge, step)) return;
    stopDrag();
    const next = { ...size, [edge.key]: size[edge.key] + step };
    const shift = { cols: 0, lines: 0, ...(edge.start && { [edge.key]: step }) };
    const moved = Array(next.cols * next.lines).fill(null);
    cells.forEach((id, at) => {
      if (id) moved[(Math.floor(at / size.cols) + shift.lines) * next.cols + (at % size.cols) + shift.cols] = id;
    });
    cursor = { x: 0, y: 0 };
    anchor = cursor;
    update({ size: next, cells: moved });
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

  const save = async () => {
    if (edit.saving) return;
    stopDrag();
    const unnamed = rooms.find((room) => !room.name.trim());
    if (unnamed) {
      toast('部屋の名前を入力してください', { error: true });
      select(unnamed.id);
      side.querySelector('input').focus();
      return;
    }
    const next = rooms.map((room) => ({ room, boxes: boxesOf(cells, size, room.id) }));
    const empty = next.find(({ boxes }) => !boxes.length)?.room;
    if (empty) {
      toast(`部屋「${shownName(empty)}」にマスがありません。マスを塗るか、部屋を削除してください`, { error: true });
      select(empty.id);
      return;
    }
    await saveEdit(edit, () => saveRooms(next.map(({ room, boxes }) => withBoxes({ ...room, name: room.name.trim() }, boxes)), { ...size }), '保存しました。');
    // 失敗して編集に戻ったときに、押せないボタンをそろえ直す
    if (itemEdit === edit) redraw();
  };

  const add = actionButton('＋ 部屋', () => {
    const room = { id: crypto.randomUUID(), name: '新しい部屋', cats: [] };
    selectedId = room.id;
    update({ rooms: [...rooms, room] });
    drawSide();
    side.querySelector('input').select();
  });
  const cancel = actionButton('キャンセル', cancelItemEdit);
  cancel.title = 'Esc';
  const done = actionButton('完了', save, 'primary');
  done.title = 'Ctrl+S';
  bar.append(status, undo, add, cancel, done);

  const modes = el('div', 'plan-modes');
  for (const [text, value] of [['塗る', false], ['消す', true]]) {
    const button = actionButton(text, () => {
      erasing = value;
      for (const other of modes.children) other.setAttribute('aria-pressed', String(other === button));
    }, value ? 'is-erase' : '');
    button.setAttribute('aria-pressed', String(value === erasing));
    modes.append(button);
  }
  const hint = el('p', 'form-hint');
  hint.append(
    el('span', 'plan-mouse', '左ドラッグで塗る・右ドラッグで消す。部屋を1回押すと選べます'),
    el('span', 'plan-touch', '「塗る」「消す」を選んでドラッグします。部屋を1回押すと選べます（「塗る」のとき）'),
  );

  const body = el('div', 'plan-body');
  body.append(list, modes, canvas, hint, sizeBox, side);
  node.append(bar, body);

  const edit = { kind: 'plan', id: PLAN_ID, node, status, values, initial: values(), saving: false, failed: false, save };
  redraw();
  drawSide();
  itemEdit = edit;
  renderItems();
}
