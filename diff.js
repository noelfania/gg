/* 行ごとの差分：保存した内容と今の内容を比べる（DOM には触れない） */
window.LineDiff = (() => {
  const MAX_CELLS = 4000000; // 比べる行数の積の上限。超えたら、変わった範囲をまとめて入れ替えとして扱う

  // 空の文章は 0 行
  const toLines = (text) => (text ? text.replace(/\r\n?/g, '\n').split('\n') : []);

  // 両方に同じ順で出てくる行の組 [a の位置, b の位置] を、できるだけ多く選ぶ（LCS）
  function commonLines(a, b) {
    if (!a.length || !b.length || a.length * b.length > MAX_CELLS) return [];
    const width = b.length + 1;
    const table = new Uint16Array((a.length + 1) * width); // 値は短い方の行数までなので、上限内なら収まる
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        table[i * width + j] = a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    const pairs = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) pairs.push([i++, j++]);
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
      else j++;
    }
    return pairs;
  }

  // 書き換えた行の中で違う範囲 [開始, 終了]。絵文字の途中で切らないように、文字単位で比べる
  function markChange(del, add) {
    const a = Array.from(del.text);
    const b = Array.from(add.text);
    const shorter = Math.min(a.length, b.length);
    let head = 0;
    while (head < shorter && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    if (!head && !tail) return; // 共通の部分がなければ、行全体の色だけで分かる
    for (const [row, chars] of [[del, a], [add, b]]) {
      const start = chars.slice(0, head).join('').length;
      const end = start + chars.slice(head, chars.length - tail).join('').length;
      if (end > start) row.mark = [start, end];
    }
  }

  // 行番号は 0 から。消した行の newLine と、増えた行の oldLine は null
  function compare(before, after) {
    const a = toLines(before);
    const b = toLines(after);
    const shorter = Math.min(a.length, b.length);
    let head = 0;
    while (head < shorter && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;

    const pairs = [];
    for (let i = 0; i < head; i++) pairs.push([i, i]);
    for (const [i, j] of commonLines(a.slice(head, a.length - tail), b.slice(head, b.length - tail))) pairs.push([head + i, head + j]);
    for (let i = tail; i > 0; i--) pairs.push([a.length - i, b.length - i]);

    const rows = [];
    let oldLine = 0;
    let newLine = 0;
    // 同じ行にはさまれた範囲ごとに、消した行・増えた行の順に並べる
    for (const [nextOld, nextNew] of [...pairs, [a.length, b.length]]) {
      const dels = [];
      const adds = [];
      for (; oldLine < nextOld; oldLine++) dels.push({ type: 'del', oldLine, newLine: null, text: a[oldLine], mark: null });
      for (; newLine < nextNew; newLine++) adds.push({ type: 'add', oldLine: null, newLine, text: b[newLine], mark: null });
      for (let i = 0; i < Math.min(dels.length, adds.length); i++) markChange(dels[i], adds[i]);
      for (const row of [...dels, ...adds]) rows.push(row);
      if (oldLine < a.length && newLine < b.length) rows.push({ type: 'same', oldLine: oldLine++, newLine: newLine++, text: a[nextOld], mark: null });
    }
    return rows;
  }

  return { compare };
})();
