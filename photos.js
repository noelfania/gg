/* 「家」メニューの写真: photos テーブル（base64 の data URL）の読み書きと、写真の入力欄
 * - 物・よごれ・リビングポイントは photo_id だけを持つ。写真は見えるところの分だけ後から読む
 * - 写真は上書きしない。差し替えは新しい id で保存し、使わなくなった古い写真を消す
 * - image_url は移行前のデータ用。photos.json の取り込みで photo_id に置き換わる */

const PHOTO_MAX_SIDE = 250;
const PHOTO_MAX_LENGTH = 1000000; // photos.data の check と同じ
const PHOTO_BATCH = 20;
const PHOTO_DATA = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;

const isPhotoId = (id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || '');
const isPhotoData = (data) => typeof data === 'string' && data.length <= PHOTO_MAX_LENGTH && PHOTO_DATA.test(data);
const isWebUrl = (url) => /^https?:\/\//i.test(url || '');
const hasPhoto = (source) => isPhotoId(source?.photo_id) || isWebUrl(source?.image_url);

/* 読み込み */
let photoCache = new Map(); // id -> data URL（null = DB にない）
let photoWaiting = new Map(); // id -> { promise, resolve, reject }
let photoQueue = [];

function clearPhotos() {
  photoCache = new Map();
  photoWaiting = new Map();
  photoQueue = [];
  if ($('photo-dialog').open) $('photo-dialog').close();
  $('photo-large').removeAttribute('src');
}

async function flushPhotos() {
  const ids = photoQueue;
  const cache = photoCache; // 途中でログアウトしたら、古い方に入れて捨てる
  const waiting = photoWaiting;
  photoQueue = [];
  for (let i = 0; i < ids.length; i += PHOTO_BATCH) {
    const part = ids.slice(i, i + PHOTO_BATCH);
    try {
      const rows = await run(db.from('photos').select('id, data').in('id', part));
      const found = new Map(rows.map((row) => [row.id, row.data]));
      for (const id of part) {
        const data = found.get(id);
        cache.set(id, isPhotoData(data) ? data : null);
        waiting.get(id).resolve(cache.get(id));
      }
    } catch (error) {
      for (const id of part) waiting.get(id).reject(error); // 覚えないので、次に表示するとき読み直す
    }
    for (const id of part) waiting.delete(id);
  }
}

// 同じころに頼まれた写真は、まとめて読む
function loadPhoto(id) {
  if (photoCache.has(id)) return Promise.resolve(photoCache.get(id));
  if (!isPhotoId(id)) return Promise.resolve(null);
  if (!photoWaiting.has(id)) {
    const entry = {};
    entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
    photoWaiting.set(id, entry);
    photoQueue.push(id);
    if (photoQueue.length === 1) setTimeout(flushPhotos, 30);
  }
  return photoWaiting.get(id).promise;
}

/* 表示 */
const photoStarts = new WeakMap();
const photoObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting && entry.target.isConnected) continue;
    photoObserver.unobserve(entry.target);
    if (entry.isIntersecting) photoStarts.get(entry.target)?.();
  }
}) : null;

// source は photo_id（移行前は image_url）を持つデータ。読み込む間はスケルトン、写真がなければ fallback() か頭文字を出す
function photoImage(source, alt, className, fallback) {
  const wrap = el('div', className);
  const setLoading = (on) => wrap.classList.toggle('is-loading', on);
  const showFallback = () => {
    setLoading(false);
    wrap.replaceChildren(fallback ? fallback() : el('span', 'item-initial', (alt || '?').trim().charAt(0)));
  };
  const show = (src) => {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', showFallback, { once: true });
    img.addEventListener('load', () => setLoading(false), { once: true });
    img.src = src;
    wrap.replaceChildren(img);
  };
  const id = source?.photo_id;
  if (isPhotoId(id)) {
    setLoading(!photoCache.get(id));
    const start = () => loadPhoto(id).then((data) => (data ? show(data) : showFallback()), showFallback);
    if (photoCache.get(id)) show(photoCache.get(id));
    else if (photoObserver) {
      photoStarts.set(wrap, start);
      photoObserver.observe(wrap);
    } else start();
  } else if (isWebUrl(source?.image_url)) show(source.image_url);
  else showFallback();
  return wrap;
}

async function openPhoto(source, caption) {
  let src = isPhotoId(source.photo_id) ? null : source.image_url;
  try {
    src ||= await loadPhoto(source.photo_id);
  } catch (error) {
    toast(`写真を読み込めませんでした: ${error.message}`, { error: true });
    return;
  }
  if (!src) {
    toast('写真が見つかりません', { error: true });
    return;
  }
  $('photo-large').src = src;
  $('photo-large').alt = caption || '写真';
  $('photo-caption').textContent = [caption, isWebUrl(source.image_source) ? '' : source.image_source].filter(Boolean).join(' — ');
  if (!$('photo-dialog').open) $('photo-dialog').showModal();
}
$('photo-dialog').addEventListener('click', () => $('photo-dialog').close());

/* 保存・削除 */
// 長い辺を PHOTO_MAX_SIDE までにして、写真データの文字列にする
async function shrinkImage(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('この画像は読み込めません。JPEG・PNG・WebP を使ってください');
  }
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let data = canvas.toDataURL('image/webp', 0.85);
  if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', 0.85); // webp を作れないブラウザ
  if (!isPhotoData(data)) throw new Error('この画像は保存できる大きさにできませんでした');
  return data;
}

async function savePhotos(rows) {
  if (!rows.length) return;
  // 保存し直しても同じ id なので、二重にならない
  await run(db.from('photos').upsert(rows.map(({ id, data }) => ({ id, data })), { onConflict: 'user_id,id' }));
  for (const { id, data } of rows) photoCache.set(id, data);
}

// 説明（マークダウン）の中の写真: ![説明](photo:<id>)
const BODY_PHOTO = /photo:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/gi;
const bodyPhotoIds = (data) => [...String(data?.body ?? '').matchAll(BODY_PHOTO)].map((match) => match[1]);
const ingredientPhotoIds = (data) => (Array.isArray(data?.ingredients) ? data.ingredients.map((row) => row?.photo_id) : []); // レシピの材料
const photoIds = (data) => [data?.photo_id, ...bodyPhotoIds(data), ...ingredientPhotoIds(data)].filter(isPhotoId);

// before が使っていた写真のうち、もうどこからも使われていないものを消す
async function removeUnusedPhotos(before) {
  const used = new Set([...itemsState.items, ...itemsState.stains, ...itemsState.recipes].flatMap(photoIds));
  const unused = [...new Set(photoIds(before))].filter((id) => !used.has(id));
  if (!unused.length) return;
  try {
    await run(db.from('photos').delete().in('id', unused));
    for (const id of unused) photoCache.delete(id);
  } catch (error) {
    console.warn('使わなくなった写真を消せませんでした', error); // 本体の保存は済んでいる
  }
}

/* 入力欄 */
const imageFile = (transfer) => [...(transfer?.files || [])].find((file) => file.type.startsWith('image/'));

// 写真を選ぶ・貼り付ける・消す欄。「完了」を押すまで DB には書かない
function photoField(source, label = '写真', hint = '') {
  const original = { photo_id: source.photo_id, image_url: source.image_url };
  let current = original;
  let added = null; // { id, data }
  let turn = 0;
  let working = false;

  const node = el('div', 'form-field photo-field');
  const box = el('div', 'photo-box');
  box.tabIndex = 0;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `${label}（Ctrl+V で貼り付け）`);
  const preview = el('div', 'photo-preview');
  const file = el('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.hidden = true;

  const draw = () => {
    if (working) preview.replaceChildren(el('span', 'photo-empty', '処理中…'));
    else if (added) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = added.data;
      preview.replaceChildren(img);
    } else if (hasPhoto(current)) preview.replaceChildren(photoImage(current, label, 'photo-current', () => el('span', 'photo-empty', '読み込めません')));
    else preview.replaceChildren(el('span', 'photo-empty', '写真なし'));
    remove.hidden = working || !(added || hasPhoto(current));
  };

  const set = async (blob) => {
    if (itemEdit?.saving) return;
    turn += 1;
    const mine = turn;
    working = true;
    draw();
    let data = null;
    try {
      data = await shrinkImage(blob);
    } catch (error) {
      if (mine === turn) toast(error.message, { error: true });
    }
    if (mine !== turn) return; // 後から選んだ写真を優先する
    if (data) added = { id: crypto.randomUUID(), data };
    working = false;
    draw();
  };

  const choose = actionButton('写真を選ぶ', () => file.click());
  const paste = actionButton('貼り付け', async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((name) => name.startsWith('image/'));
        if (!type) continue;
        await set(await item.getType(type));
        return;
      }
      toast('クリップボードに画像がありません', { error: true });
    } catch {
      box.focus();
      toast('このボタンでは読み取れませんでした。写真の欄で Ctrl+V を押してください', { error: true });
    }
  });
  const remove = actionButton('削除', async () => {
    if (!(await confirmDialog('この写真を削除しますか？\n「完了」を押すと確定します。', { ok: '削除', danger: true }))) return;
    turn += 1;
    added = null;
    current = {};
    draw();
  }, 'danger-text');
  file.addEventListener('change', () => {
    const picked = file.files[0];
    file.value = '';
    if (picked) set(picked);
  });

  const buttons = el('div', 'photo-buttons');
  buttons.append(choose, paste, remove, el('span', 'form-hint', hint || 'Ctrl+V・ドラッグでも入れられます'));
  box.append(preview, buttons, file);
  node.append(el('span', 'form-label', label), box);
  draw();

  // 画像の貼り付けなら受け取る。文字の欄に文字もあるときは、普通の貼り付けにする
  const onPaste = (event) => {
    if (event.defaultPrevented) return;
    const image = imageFile(event.clipboardData);
    if (!image) return;
    const typing = ['INPUT', 'TEXTAREA'].includes(event.target.tagName);
    if (typing && event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    set(image);
  };
  const onDrop = (event) => {
    if (event.defaultPrevented || ![...event.dataTransfer.types].includes('Files')) return;
    event.preventDefault(); // ブラウザがファイルを開いて、入力が消えるのを防ぐ
    const image = imageFile(event.dataTransfer);
    if (image) set(image);
    else toast('画像ファイルを入れてください', { error: true });
  };

  return {
    node,
    onPaste,
    // area の中での貼り付け・ドラッグを、この写真で受ける
    listen(area) {
      area.addEventListener('paste', onPaste);
      area.addEventListener('dragover', (event) => {
        if ([...event.dataTransfer.types].includes('Files')) event.preventDefault();
      });
      area.addEventListener('drop', onDrop);
    },
    focus: () => box.focus(),
    busy: () => working,
    filled: () => Boolean(added) || hasPhoto(current),
    value: () => added?.id || current.photo_id || current.image_url || '',
    added: () => (added ? [added] : []),
    // 保存するデータに反映する
    apply(data) {
      if (!added && current === original) return;
      delete data.photo_id;
      delete data.image_url;
      delete data.image_source; // 元の写真の出典は合わない
      if (added) data.photo_id = added.id;
    },
  };
}

// どの欄も選んでいないときの Ctrl+V は、編集中の物・よごれの写真にする
document.addEventListener('paste', (event) => {
  if (event.target === document.body && itemEdit?.photo && document.body.contains(itemEdit.node)) itemEdit.photo.onPaste(event);
});

/* リンクの写真を photo_id に置き換える（移行）。photos は url -> { id, source } */
function detachUrls(data, photos) {
  let left = 0;
  const swap = (source) => {
    const { image_url: url, ...rest } = source;
    if (!url) return source;
    const photo = photos.get(url);
    if (!photo) {
      left += 1;
      return source;
    }
    if (isWebUrl(rest.image_source)) {
      if (photo.source) rest.image_source = photo.source;
      else delete rest.image_source;
    }
    return { ...rest, photo_id: photo.id };
  };
  const result = swap(data);
  const next = { ...result };
  delete next.url; // 商品ページ
  if (next.image_url === '') delete next.image_url;
  if (next.tips) next.tips = next.tips.map(swap);
  if (next.notes) next.notes = next.notes.replace(/(短縮リンク\s*)?https?:\/\/amzn\.asia\/\S+(\s*→)?\s*\.?\s*/g, '').trim();
  return { data: next, changed: JSON.stringify(next) !== JSON.stringify(data), left };
}
