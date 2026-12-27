/* 「エンタメ」メニューの「요리 레시피」: 料理の一覧と作り方を見る（表示だけ）
 * データは items テーブルの id が recipe: の行（category は空）。一覧の土台は items.js
 * - ingredients = [{ group, name, amount, unit, about, note, photo_id }]。amount は1人分で、数字か '1/3' のような文字。photo_id は市販品の写真
 *   about は身近な物での目安（'밥숟가락 {3}번'）。{ } の数字は人数に合わせて変わる
 *   more は1人分増えるごとに足す割合（省くと 1 = 単純なかけ算）。水・油・調味料は 0.8 など
 *   taste は、増やしたとき味を見ながら足す調味料
 * - steps = [{ text, heat, fry, minutes, layers }]。text の {150} は人数に合わせて変わる。{150|0.8} は more が 0.8
 *   layers は鍋に重ねる順（上から）の絵: [{ name, note, kind: 'vegetable' | 'meat', size }]。size は厚みの割合
 * - batch は一度に作れる人数。超えたら分けて作るように知らせる
 * - 人数の計算は画面の上だけ。保存しない */

const SERVINGS_MAX = 3;
const IH_HEATS = [80, 200, 500, 700, 1000, 1400]; // 「加熱」1〜6 のおよその火力（W）
const IH_FRIES = [150, 160, 170, 180, 190, 200]; // 「揚げ物」の温度（℃）

let recipeServings = { id: null, count: 1 }; // 別のレシピを開いたら1人分に戻す

const isRecipeId = (id) => String(id ?? '').startsWith('recipe:');
const recipeList = (value) => (Array.isArray(value) ? value.filter(Boolean) : []);

/* 分量の計算。誤差が出ないように分数で持つ */
const divisor = (a, b) => (b ? divisor(b, a % b) : a);

function parseAmount(value) {
  const text = String(value ?? '').trim();
  const fraction = /^(?:(\d+)(?:\s*과\s*|\s+))?(\d+)\/(\d+)$/.exec(text);
  if (fraction) {
    const [whole, top, bottom] = [Number(fraction[1] || 0), Number(fraction[2]), Number(fraction[3])];
    return bottom ? { top: whole * bottom + top, bottom, fraction: true } : null;
  }
  const decimal = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!decimal) return null;
  const digits = decimal[2] || '';
  return { top: Number(decimal[1] + digits), bottom: 10 ** digits.length, fraction: false };
}

// 割り切れない量は、量りやすい刻みにそろえる（50 以上は 10、分数は元の刻み、ほかは 0.5）
function roundedAmount({ top, bottom, fraction }, factor) {
  const value = (top / bottom) * factor;
  if (fraction) return `${Math.max(1, Math.round(value * bottom))}/${bottom}`;
  const step = top / bottom >= 50 ? 10 : 0.5;
  return Math.max(step, Math.round(value / step) * step);
}

// 分数で書いた量は分数のまま、ほかは小数で返す。数字でなければ null
function scaleAmount(value, servings, more = 1) {
  const amount = parseAmount(value);
  if (!amount) return null;
  if (servings > 1 && more !== 1) return scaleAmount(roundedAmount(amount, 1 + (servings - 1) * more), 1);
  const top = amount.top * servings;
  if (!amount.fraction) return String(Number((top / amount.bottom).toFixed(4)));
  const whole = Math.floor(top / amount.bottom);
  const rest = top % amount.bottom;
  if (!rest) return String(whole);
  const common = divisor(rest, amount.bottom);
  const part = `${rest / common}/${amount.bottom / common}`;
  return whole ? `${whole}과 ${part}` : part;
}

/* 一覧・検索 */
function sortRecipes() {
  itemsState.recipes.sort((a, b) => itemName(a).localeCompare(itemName(b), 'ko'));
}

const recipeText = (recipe) => [
  recipe.name,
  recipe.keywords,
  ...recipeList(recipe.ingredients).map((row) => row.name),
  ...recipeList(recipe.steps).map((step) => String(step.text ?? '').replace(/\{([^{}|]*)[^{}]*\}/g, '$1')),
  ...recipeList(recipe.tips),
].filter(Boolean).join('\n');

// 検索の窓（app.js）に出すレシピの結果。名前に合うものを上に出す
function searchRecipes(words) {
  const title = '🍳 요리 레시피';
  if (itemsState.error) return [{ title, rows: [], note: `読み込めませんでした: ${itemsState.error}` }];
  if (!itemsState.listed) return [{ title, rows: [], note: '読み込み中…' }];
  const inName = (recipe) => hasWords(itemName(recipe), words);
  const found = itemsState.recipes.filter((recipe) => hasWords(recipeText(recipe), words));
  const rows = [...found.filter(inName), ...found.filter((recipe) => !inName(recipe))].map((recipe) => ({
    key: recipe.id,
    title: itemName(recipe),
    snippet: inName(recipe) ? '' : snippetFor(recipeText(recipe), words),
    thumb: () => photoImage(recipe, itemName(recipe), 'search-thumb'),
    open: () => openRecipe(recipe.id),
  }));
  return [{ title, rows }];
}

async function selectRecipes() {
  if (recipesMode() && itemsActive) return true;
  if (!(await canLeave())) return false;
  openItemsPanel(true);
  render();
  scrollActiveTab();
  return true;
}

async function openRecipe(id) {
  if (!(await selectRecipes())) return;
  itemsState.selectedId = id;
  itemsState.showDetail = true;
  renderItems();
  selectItem(id, true); // 一覧の位置も合わせる
}

/* 詳細 */
const SPOON_NOTE = '1큰술 = 15ml(밥숟가락 1번 반), 1작은술 = 5ml(밥숟가락 반). 밥숟가락에 평평하게 담은 어림값입니다.';

function amountNode({ amount: value, unit, about, more, taste }, servings) {
  const node = el('span', 'recipe-amount');
  const scaled = scaleAmount(value, servings, more);
  node.append(el('span', scaled !== null && servings > 1 ? 'is-scaled' : '', scaled ?? value ?? ''), unit || '');
  if (about) {
    const line = scaledText(about, servings, 'recipe-about', more);
    line.prepend('≈ ');
    node.append(line);
  }
  if (taste && servings > 1) node.append(el('span', 'recipe-about', '맛을 보고 더 넣기'));
  return node;
}

// 市販品は、店で探せるように写真を付ける。押すと大きく見せる
function ingredientName(row) {
  const node = el('span', 'recipe-name');
  if (hasPhoto(row)) {
    const caption = [row.name, row.note].filter(Boolean).join(' · ');
    const button = actionButton('', () => openPhoto(row, caption), 'recipe-photo');
    button.setAttribute('aria-label', `${row.name} 사진 크게 보기`);
    button.append(photoImage(row, row.name, 'recipe-thumb'));
    node.append(button);
  }
  node.append(el('span', null, row.name));
  return node;
}

// { } で囲んだ数字を人数に合わせる
function scaledText(text, servings, className, more = 1) {
  const node = el('span', className);
  String(text ?? '').split(/(\{[^{}]*\})/).forEach((part) => {
    const [value, ratio] = part.startsWith('{') ? part.slice(1, -1).split('|') : [];
    const scaled = value ? scaleAmount(value, servings, Number(ratio) || more) : null;
    if (scaled === null) node.append(part);
    else node.append(el('span', servings > 1 ? 'is-scaled' : '', scaled));
  });
  return node;
}

// 鍋に何をどの順に重ねるかの絵
function potPicture(layers) {
  const pot = el('div', 'pot');
  const body = el('div', 'pot-body');
  for (const layer of layers) {
    const row = el('div', `pot-layer${['vegetable', 'meat'].includes(layer.kind) ? ` is-${layer.kind}` : ''}`);
    row.style.flexGrow = String(Math.min(4, Math.max(1, Number(layer.size) || 1)));
    row.append(el('strong', null, layer.name));
    if (layer.note) row.append(el('span', null, layer.note));
    body.append(row);
  }
  pot.append(el('div', 'pot-lid', '뚜껑'), body);
  return pot;
}

function ihButton(step) {
  const heat = IH_HEATS[step.heat - 1];
  if (!heat && !IH_FRIES.includes(step.fry)) return null;
  const button = actionButton('', () => openIh(heat ? step.heat : null, heat ? null : step.fry), 'ih-button');
  button.append(el('small', null, 'IH'), heat ? `加熱 ${step.heat}` : `揚げ物 ${step.fry}℃`);
  button.title = heat ? `약 ${heat}W. 누르면 IH 표를 봅니다` : '누르면 IH 표를 봅니다';
  return button;
}

function servingsControl(recipe, servings) {
  const node = el('div', 'servings');
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', '인분');
  const change = (step) => {
    recipeServings = { id: recipe.id, count: servings + step };
    const top = $('items-detail').scrollTop;
    renderItemDetail();
    $('items-detail').scrollTop = top;
    const buttons = [...$('items-detail').querySelectorAll('.servings button')];
    const same = buttons[step < 0 ? 0 : 1];
    (same.disabled ? buttons.find((button) => !button.disabled) : same).focus();
  };
  const less = actionButton('−', () => change(-1));
  const more = actionButton('＋', () => change(1));
  less.setAttribute('aria-label', '1인분 줄이기');
  more.setAttribute('aria-label', '1인분 늘리기');
  less.disabled = servings <= 1;
  more.disabled = servings >= SERVINGS_MAX;
  const count = el('output', null, `${servings}인분`);
  node.append(less, count, more);
  return node;
}

function renderRecipeDetail(detail) {
  const recipe = itemsState.recipes.find((other) => other.id === itemsState.selectedId);
  if (!recipe) return;
  if (recipeServings.id !== recipe.id) recipeServings = { id: recipe.id, count: 1 };
  const servings = recipeServings.count;

  const head = el('header', 'detail-head');
  const title = el('div', 'detail-title');
  title.append(el('h2', null, itemName(recipe)));
  const actions = el('div', 'item-actions');
  actions.append(backButton(), servingsControl(recipe, servings));
  head.append(title, actions);
  detail.append(head);
  if (servings > 1) detail.append(el('p', 'recipe-note', '시간과 불 세기는 1인분 기준입니다. 양이 늘면 조금 더 걸리니 상태를 보며 조절하세요.'));
  if (servings > recipe.batch) detail.append(el('p', 'recipe-note is-warning', `한 번에 ${recipe.batch}인분까지가 좋습니다. 재료를 나눠서 만드세요.`));

  const ingredients = recipeList(recipe.ingredients);
  if (ingredients.length) {
    const box = infoBox('재료');
    const list = el('ul', 'recipe-ingredients');
    let group = '';
    for (const row of ingredients) {
      if (row.group && row.group !== group) list.append(el('li', 'recipe-group', row.group));
      group = row.group || '';
      const line = el('li');
      line.append(ingredientName(row), amountNode(row, servings), el('span', 'recipe-memo', row.note));
      list.append(line);
    }
    box.append(list);
    if (ingredients.some((row) => /큰술|작은술/.test(row.unit))) box.append(el('p', 'item-source', SPOON_NOTE));
    detail.append(box);
  }

  const steps = recipeList(recipe.steps);
  if (steps.length) {
    const box = infoBox('만드는 법');
    const list = el('ol', 'stain-steps recipe-steps');
    for (const step of steps) {
      const line = el('li');
      line.append(scaledText(step.text, servings, 'recipe-step-text'));
      const marks = el('span', 'recipe-marks');
      const button = ihButton(step);
      if (button) marks.append(button);
      if (step.minutes) marks.append(el('span', 'recipe-time', `⏱ ${step.minutes}분`));
      if (marks.childElementCount) line.append(marks);
      const layers = recipeList(step.layers);
      if (layers.length) line.append(potPicture(layers));
      list.append(line);
    }
    box.append(list);
    detail.append(box);
  }

  const tips = recipeList(recipe.tips);
  if (tips.length) {
    const box = infoBox('💡 팁');
    const list = el('ul', 'recipe-tips');
    for (const tip of tips) list.append(el('li', null, tip));
    box.append(list);
    detail.append(box);
  }
  if (recipe.source) detail.append(el('p', 'item-source', `출처: ${recipe.source}`));
}

/* IH の表 */
const findIh = () => itemsState.items.find((item) => /IH/.test(itemName(item)) && /ヒーター/.test(itemName(item)));

function openIh(heat, fry) {
  const cells = (values, label, current) => values.map((value, index) => {
    const cell = el('li', null, label(value, index));
    if (current(value, index)) cell.setAttribute('aria-current', 'true');
    return cell;
  });
  $('ih-heats').replaceChildren(...cells(IH_HEATS, (watt, index) => `${index + 1}: 약 ${watt}W`, (watt, index) => index + 1 === heat));
  $('ih-fries').replaceChildren(...cells(IH_FRIES, (degree) => `${degree}℃`, (degree) => degree === fry));
  $('ih-item').hidden = !findIh();
  $('ih-dialog').showModal();
}

$('ih-close').addEventListener('click', () => $('ih-dialog').close());
$('ih-dialog').addEventListener('click', (event) => { if (event.target === $('ih-dialog')) $('ih-dialog').close(); });
$('ih-item').addEventListener('click', () => {
  const item = findIh();
  $('ih-dialog').close();
  if (item) openItem(item.id);
});
$('recipes-tab').addEventListener('click', selectRecipes);
