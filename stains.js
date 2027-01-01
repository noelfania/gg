/* 「家」メニューの「よごれ」: 汚れの写真から、落とし方と家にある製品を引く。衣類の種類ごとの洗い方も同じ形で持つ
 * データは items テーブルの id が stain: の行（category は空）。一覧・編集の土台は items.js */

const CLOTHES_PLACE = '衣類の洗い方'; // 汚れではなく、衣類の種類ごとの洗い方
const STAIN_PLACES = [CLOTHES_PLACE, '服', '靴下・靴', '浴室', 'トイレ', 'キッチン', '洗濯機'];
const STAIN_OTHER = 'その他';

/* 写真がない汚れの絵。base = 下地、spot = 汚れの形 */
const ART_BASES = {
  shirt: ['服', '<path d="M42 20 18 32 8 58l17 7 5-9v46h60V56l5 9 17-7-10-26-24-12c-4 9-32 9-36 0Z" fill="#fff" stroke="#aab2bf" stroke-width="2" stroke-linejoin="round"/>'],
  sock: ['靴下', '<path d="M46 12h34v46c0 8-4 13-10 18L46 96c-9 7-22 6-27-2-5-7-2-16 6-21l15-10c4-3 6-6 6-11Z" fill="#fff" stroke="#aab2bf" stroke-width="2" stroke-linejoin="round"/><path d="M46 22h34" stroke="#aab2bf" stroke-width="2"/>'],
  tile: ['タイル・床', '<path d="M8 8h104v104H8Z" fill="#fff" stroke="#aab2bf" stroke-width="2"/><path d="M8 43h104M8 77h104M43 8v104M77 8v104" stroke="#c3cad4" stroke-width="2"/>'],
  board: ['まな板・布', '<rect x="14" y="22" width="92" height="76" rx="9" fill="#fff" stroke="#aab2bf" stroke-width="2"/><circle cx="94" cy="34" r="4" fill="#dde2e9"/>'],
};
const ART_SPOTS = {
  splash: ['しみ', '<path d="M60 51c9-3 18 3 17 12-1 10-9 16-18 15-10-1-17-8-15-16 1-6 8-9 16-11Z"/><circle cx="80" cy="50" r="3"/><circle cx="43" cy="82" r="3.5"/><circle cx="73" cy="86" r="2.5"/>'],
  drops: ['はね', '<circle cx="47" cy="55" r="4.5"/><circle cx="62" cy="64" r="6"/><circle cx="76" cy="55" r="3"/><circle cx="50" cy="76" r="3"/><circle cx="71" cy="79" r="4.5"/><circle cx="60" cy="48" r="2.5"/>'],
  collar: ['えり・そで口', '<path d="M42 20c4 9 32 9 36 0l5 3c-5 14-41 14-46 0ZM8 58l17 7 2-4-17.500-7ZM112 58l-17 7-2-4 17.500-7Z"/>'],
  armpit: ['わき', '<path d="M30 52c9 0 13 8 10 18-3 6-8 5-10 3ZM90 52c-9 0-13 8-10 18 3 6 8 5 10 3Z"/>'],
  hem: ['すそ', '<circle cx="38" cy="95" r="5"/><circle cx="50" cy="89" r="3.500"/><circle cx="60" cy="96" r="4.500"/><circle cx="72" cy="90" r="3"/><circle cx="82" cy="95" r="5"/><circle cx="45" cy="80" r="2"/><circle cx="77" cy="80" r="2"/>'],
  sole: ['足の裏', '<path d="M22 79c-6 8-3 18 6 19 6 1 12-1 18-5l24-19c5-4 8-8 8-14-9 2-12 8-19 13-13 10-28 18-37 6Z"/>'],
  ring: ['輪のあと', '<path fill-rule="evenodd" d="M60 38a22 22 0 1 0 .1 0ZM60 46a14 14 0 1 1-.1 0Z"/>'],
};

const isStainId = (id) => String(id ?? '').startsWith('stain:');
const stainPlace = (stain) => stain.place || STAIN_OTHER;

function stainArt(art) {
  const base = Object.hasOwn(ART_BASES, art?.base) ? art.base : 'shirt';
  const spot = Object.hasOwn(ART_SPOTS, art?.spot) ? art.spot : 'splash';
  const color = /^#[0-9a-f]{6}$/i.test(art?.color || '') ? art.color : '#8a6d4b';
  const wrap = el('span', 'stain-art');
  // 中身は上の決まった図形と、確認済みの色だけ
  wrap.innerHTML = `<svg viewBox="0 0 120 120" aria-hidden="true">${ART_BASES[base][1]}<g fill="${color}" fill-opacity=".8">${ART_SPOTS[spot][1]}</g></svg>`;
  return wrap;
}

const stainImage = (stain, className) => photoImage(stain, stain.name, className, () => stainArt(stain.art));

/* 一覧 */
function stainPlaces() {
  const used = new Set(itemsState.stains.map(stainPlace));
  return [...STAIN_PLACES, ...[...used].filter((place) => !STAIN_PLACES.includes(place) && place !== STAIN_OTHER), STAIN_OTHER];
}

function sortStains() {
  const places = stainPlaces();
  itemsState.stains.sort((a, b) => places.indexOf(stainPlace(a)) - places.indexOf(stainPlace(b)) || (a.order ?? 0) - (b.order ?? 0));
}

function stainGroups() {
  return stainPlaces()
    .map((place) => ({ title: place, rows: itemsState.stains.filter((stain) => stainPlace(stain) === place) }))
    .filter((group) => group.rows.length);
}

const findStains = (words) => itemsState.stains.filter((stain) => hasWords([stain.name, stain.place, stain.cause, stain.keywords, ...(stain.steps || []), ...(stain.settings || []).flatMap(({ name, value }) => [name, value])].join(' '), words));

/* 洗い方の表（コース・洗剤・すすぎなど）。編集では1行に「名前: 内容」と書く */
const settingsToText = (settings) => (settings || []).map(({ name, value }) => (name ? `${name}: ${value}` : value)).join('\n');

function settingsFromText(text) {
  return fromLines(text).map((line) => {
    const [, name, value] = /^([^:：]+)[:：]\s*(.+)$/.exec(line) || [null, '', line];
    return { name: name.trim(), value };
  });
}

function settingsTable(settings) {
  const table = el('table', 'stain-settings');
  const body = el('tbody');
  for (const { name, value } of settings) {
    const row = el('tr');
    const head = el('th', null, name);
    head.scope = 'row';
    row.append(head, el('td', null, value));
    body.append(row);
  }
  table.append(body);
  return table;
}

/* 詳細 */
function openStainProduct(item) {
  setCat(item.category);
  itemsState.selectedId = item.id;
  itemsState.showDetail = true;
  renderItems();
  selectItem(item.id, true); // 一覧の位置も合わせる
}

function openStain(id) {
  setCat(STAIN_CAT);
  itemsState.selectedId = id;
  itemsState.showDetail = true;
  renderItems();
  selectItem(id, true); // 一覧の位置も合わせる
}

function renderStainDetail(detail) {
  const stain = itemsState.stains.find((other) => other.id === itemsState.selectedId);
  if (!stain) return;

  detail.append(detailHead(stain.name, stainPlace(stain), () => editStain(stain), () => deleteStain(stain)));
  if (stain.cause) detail.append(el('p', 'stain-cause', stain.cause));
  if (stain.settings?.length) detail.append(settingsTable(stain.settings));
  const isClothes = stainPlace(stain) === CLOTHES_PLACE;

  if (stain.steps?.length) {
    const box = infoBox(isClothes ? '洗い方' : '落とし方');
    const list = el('ol', 'stain-steps');
    for (const step of stain.steps) list.append(el('li', null, step));
    box.append(list);
    detail.append(box);
  }

  if (stain.why) {
    const box = infoBox(isClothes ? '🔬 なぜこう洗う？' : '🔬 なぜ落ちる？');
    box.append(el('p', 'stain-why', stain.why));
    detail.append(box);
  }

  if (stain.avoid?.length) {
    const box = infoBox('⚠️ やってはいけないこと');
    box.classList.add('stain-avoid');
    const list = el('ul');
    for (const line of stain.avoid) list.append(el('li', null, line));
    box.append(list);
    detail.append(box);
  }

  const products = (stain.products || []).map((id) => itemsState.items.find((item) => item.id === id)).filter(Boolean);
  if (products.length) {
    const box = infoBox('家にある製品');
    const list = el('div', 'stain-products');
    for (const item of products) {
      const button = actionButton('', () => openStainProduct(item), 'stain-product');
      button.append(photoImage(item, itemName(item), 'stain-product-thumb'), el('span', null, itemName(item)));
      list.append(button);
    }
    box.append(list);
    detail.append(box);
  }

  if (hasPhoto(stain)) {
    const line = el('p', 'item-source', '写真: ');
    line.append(actionButton(stain.image_caption || '汚れの例', () => openPhoto(stain, stain.image_caption), 'photo-link'));
    if (stain.image_source && !isWebUrl(stain.image_source)) line.append(`（${stain.image_source}）`);
    detail.append(line);
  }
}

/* 編集 */
function productPicker(ids) {
  const node = el('div', 'stain-picker');
  const list = el('div', 'stain-picked');
  const select = el('select');
  let picked = [...ids];
  const draw = () => {
    list.replaceChildren(...picked.map((id) => {
      const item = itemsState.items.find((other) => other.id === id);
      const row = el('div', 'stain-picked-row');
      const name = item ? itemName(item) : `${id}（見つかりません）`;
      const remove = actionButton('外す', () => {
        picked = picked.filter((other) => other !== id);
        draw();
      });
      remove.setAttribute('aria-label', `${name} を外す`);
      row.append(el('span', null, name), remove);
      return row;
    }));
    select.replaceChildren(new Option('＋ 製品を選んで追加', ''));
    for (const category of categoryNames()) {
      const group = el('optgroup');
      group.label = category;
      for (const item of itemsState.items) {
        if (item.category === category && !picked.includes(item.id)) group.append(new Option(itemName(item), item.id));
      }
      if (group.childElementCount) select.append(group);
    }
  };
  select.setAttribute('aria-label', '製品を追加');
  select.addEventListener('change', () => {
    if (!select.value) return;
    picked.push(select.value);
    draw();
  });
  draw();
  node.append(list, select);
  return { node, ids: () => picked };
}

function optionSelect(entries, value) {
  const select = el('select');
  for (const [key, label] of entries) select.append(new Option(label, key));
  select.value = value;
  return select;
}

function editStain(stain) {
  const isNew = !stain;
  const base = stain || { id: `stain:${crypto.randomUUID()}`, place: STAIN_PLACES[0] };
  const artEntries = (map) => Object.entries(map).map(([key, [label]]) => [key, label]);
  const fields = {
    name: textInput(base.name),
    place: optionSelect(stainPlaces().map((place) => [place, place]), stainPlace(base)),
    cause: textArea(base.cause, 2),
    settings: textArea(settingsToText(base.settings), 6),
    steps: textArea((base.steps || []).join('\n'), 6),
    why: textArea(base.why, 4),
    avoid: textArea((base.avoid || []).join('\n'), 4),
    image_caption: textInput(base.image_caption),
    art_base: optionSelect(artEntries(ART_BASES), base.art?.base || 'shirt'),
    art_spot: optionSelect(artEntries(ART_SPOTS), base.art?.spot || 'splash'),
    art_color: textInput(base.art?.color || '#8a6d4b', 'color'),
    keywords: textInput(base.keywords),
  };
  const products = productPicker(base.products || []);
  const photo = photoField(base, '写真', 'Ctrl+V・ドラッグでも入れられます。なければ下の絵を表示します');

  const pair = (...nodes) => {
    const row = el('div', 'form-pair');
    row.append(...nodes);
    return row;
  };
  const picker = el('div', 'form-field');
  picker.append(el('span', 'form-label', '家にある製品'), products.node);
  const form = el('form', 'item-form');
  form.noValidate = true;
  photo.listen(form);
  form.append(
    pair(formField('よごれ・衣類の名前', fields.name), formField('場所', fields.place)),
    formField('正体・効く洗剤、洗い方の要点', fields.cause),
    formField('洗濯の設定', fields.settings, '1行に1つ。例: コース: 標準'),
    formField('落とし方・洗い方', fields.steps, '1行に1手順'),
    formField('なぜ？', fields.why, '汚れが落ちるしくみ、その洗い方にする理由'),
    formField('やってはいけないこと', fields.avoid, '1行に1つ'),
    picker,
    photo.node,
    formField('写真の説明', fields.image_caption),
    pair(formField('絵の下地', fields.art_base), formField('汚れの形', fields.art_spot), formField('汚れの色', fields.art_color)),
    formField('検索用のことば', fields.keywords),
  );

  const values = () => JSON.stringify([Object.values(fields).map((field) => field.value), products.ids(), photo.value()]);

  const save = () => {
    const text = (key) => fields[key].value.trim();
    const fail = (key, message) => {
      toast(message, { error: true });
      fields[key].focus();
    };
    if (!text('name')) return fail('name', '名前を入力してください');
    if (photo.busy()) {
      toast('写真を処理中です。少し待ってから保存してください', { error: true });
      return undefined;
    }
    const data = { ...base, category: '' };
    for (const key of ['name', 'place', 'cause', 'why', 'image_caption', 'keywords']) data[key] = text(key);
    data.steps = fromLines(fields.steps.value);
    data.avoid = fromLines(fields.avoid.value);
    data.settings = settingsFromText(fields.settings.value);
    if (!data.settings.length) delete data.settings;
    data.products = [...products.ids()];
    data.art = { base: fields.art_base.value, spot: fields.art_spot.value, color: fields.art_color.value };
    photo.apply(data);
    if (isNew) data.order = Math.max(0, ...itemsState.stains.map((other) => other.order ?? 0)) + 1;
    const row = { category: '', data, updated_at: new Date().toISOString() };
    return saveEdit(edit, async () => {
      await savePhotos(photo.added());
      if (isNew) await run(db.from('items').insert({ id: data.id, ...row }));
      else await runOne(db.from('items').update(row).eq('id', data.id));
      itemsState.stains = [...itemsState.stains.filter((other) => other.id !== data.id), data];
      removeUnusedPhotos(stain); // 片付けは待たない
      itemsState.selectedId = data.id;
      itemsState.showDetail = true;
    }, isNew ? '追加しました。' : '保存しました。');
  };

  const edit = openDetailForm({ id: base.id, form, photo, values, save, isNew, title: isNew ? 'よごれを追加' : '編集', focus: fields.name });
}

async function deleteStain(stain) {
  if (!(await confirmDialog(`「${stain.name}」を削除しますか？\n元に戻せません。`, { ok: '削除', danger: true }))) return;
  const before = listGroups().flatMap((group) => group.rows);
  const index = before.findIndex((other) => other.id === stain.id);
  try {
    await runOne(db.from('items').delete().eq('id', stain.id));
  } catch (error) {
    toast(`削除できませんでした: ${error.message}`, { error: true });
    return;
  }
  itemsState.stains = itemsState.stains.filter((other) => other.id !== stain.id);
  removeUnusedPhotos(stain);
  if (itemsState.selectedId === stain.id) {
    itemsState.selectedId = (before[index + 1] || before[index - 1])?.id ?? null;
    itemsState.showDetail = false;
  }
  toast('削除しました。');
  renderItems();
}
