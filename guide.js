/* マークダウン入力ガイド：本文とカーソル位置から、編集欄の下に出す1行を決める（DOM には触れない） */
window.MarkdownGuide = (() => {
  const QUOTE_RE = /^(?: {0,3}> ?)+/;
  const FENCE_RE = /^(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}|~{3,})(.*)$/;
  const HR_RE = /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
  const HEADING_RE = /^#{1,6}(?:\s|$)/;
  const TIGHT_HEADING_RE = /^#{1,6}[^\s#]/;
  const ITEM_RE = /^(?:[-*+]|(\d{1,9})[.)])(?:\s+(.*))?$/;
  const REF_RE = /^\[[^\]]+\]:\s*\S/;
  const HTML_RE = /^<(?!https?:|mailto:)[a-z/!?]/i;
  const TABLE_RULE_RE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  const HARD_BREAK_RE = /(?: {2,}|\\|<br\s*\/?>\s*)$/i;

  function splitQuote(line) {
    const prefix = line.match(QUOTE_RE)?.[0] || '';
    return { depth: prefix.split('>').length - 1, body: line.slice(prefix.length) };
  }

  function isTableRule(line) {
    if (line == null) return false;
    const body = splitQuote(line).body.trim();
    return body.includes('|') && TABLE_RULE_RE.test(body);
  }

  // 各行の種類: blank / text / heading / tightHeading / list / table / code / hr / html / other
  function parse(text) {
    const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
    const rows = [];
    let fence = null;
    let inList = false;

    lines.forEach((line, index) => {
      const { depth, body } = splitQuote(line);
      const prev = rows[index - 1];
      const add = (kind, joinable = kind === 'text') => rows.push({ kind, depth, joinable });

      if (fence && fence.depth > depth) fence = null; // 引用が終わるとコードブロックも終わる
      if (fence) {
        const close = (fence.depth ? body : line).trim();
        if (close.length >= fence.mark.length && close === fence.mark[0].repeat(close.length)) fence = null;
        add('code');
        return;
      }

      const trimmed = body.trim();
      if (!trimmed) {
        add('blank');
        return;
      }

      const afterText = Boolean(prev?.joinable) && prev.depth === depth;
      const item = trimmed.match(ITEM_RE);
      const isItem = Boolean(item) && !HR_RE.test(trimmed)
        // 段落の直後に始められる番号付きリストは 1 からだけ
        && !(afterText && !inList && item[1] && Number(item[1]) !== 1);
      if (prev && prev.depth !== depth) inList = false;
      if (!isItem && prev?.kind === 'blank' && !/^\s/.test(body)) inList = false;

      if (/^(?: {4}|\t)/.test(body) && !inList && !afterText) {
        add('code');
        return;
      }

      const fenceMatch = trimmed.match(FENCE_RE);
      if (fenceMatch && !(fenceMatch[1][0] === '`' && fenceMatch[2].includes('`'))) {
        fence = { mark: fenceMatch[1], depth, line: index };
        if (isItem) inList = true;
        add('code');
      } else if (prev?.kind === 'html' && prev.depth === depth) add('html');
      else if (HR_RE.test(trimmed)) add('hr');
      else if (afterText && /^(?:=+|-+)$/.test(trimmed)) add('other'); // 下線式の見出し
      else if (HEADING_RE.test(trimmed)) add('heading');
      else if (TIGHT_HEADING_RE.test(trimmed)) add('tightHeading');
      else if (isItem) {
        inList = true;
        add('list', Boolean(item[2]) && !HEADING_RE.test(item[2]));
      } else if (prev?.kind === 'table' && prev.depth === depth) add('table');
      else if (trimmed.includes('|') && isTableRule(lines[index + 1])) add('table');
      else if (!afterText && REF_RE.test(trimmed)) add('other');
      else if (HTML_RE.test(trimmed)) add('html');
      else add('text');
    });

    return { lines, rows, fence };
  }

  function findIssues({ lines, rows, fence }) {
    const issues = [];
    if (fence) {
      issues.push({
        type: 'fence',
        line: fence.line,
        message: `${fence.line + 1}行目のコードブロックが閉じられていません。${fence.mark} だけの行で閉じます`,
      });
    }
    rows.forEach((row, index) => {
      const next = rows[index + 1];
      if (row.kind === 'tightHeading') {
        issues.push({
          type: 'heading',
          line: index,
          message: `${index + 1}行目：見出しにする場合は # の後に半角スペースを入れます`,
        });
      } else if (row.joinable && next?.kind === 'text' && next.depth <= row.depth && !HARD_BREAK_RE.test(lines[index])) {
        issues.push({
          type: 'join',
          line: index,
          endLine: index + 1,
          message: `${index + 1}行目と${index + 2}行目は1行につながります。改行は${index + 1}行目の末尾に半角スペース2つ、段落分けは空行`,
        });
      }
    });
    return issues;
  }

  function hintFor(row, line) {
    if (row.kind === 'list') return 'リスト：Tab で下の階層、Shift+Tab で戻す、空の項目で Enter を押すと終了';
    if (row.kind === 'heading') return '見出し：# の数（1〜6）で大きさが変わります';
    if (row.kind === 'code') return 'コードブロック：中の記法は変換されず、そのまま表示されます';
    if (row.kind === 'table' || line.trim().startsWith('|')) return '表：| で列を区切り、2行目に |---|---| を書きます。空行で終了';
    if (row.depth) return '引用：Enter で続き、空の引用行で Enter を押すと終了';
    return 'Ctrl+/ で記法一覧';
  }

  // issues: 問題のある行すべて、current: message が指しているもの
  function describe(text, cursor) {
    const parsed = parse(text);
    const current = text.slice(0, cursor).split('\n').length - 1;
    const issues = findIssues(parsed);
    if (issues.length) {
      // 閉じ忘れは以降すべてに影響するので最優先。ほかはカーソルに近いもの
      const distance = (issue) => (issue.type === 'fence' ? -1 : Math.abs(issue.line - current));
      const nearest = issues.reduce((best, issue) => (distance(issue) < distance(best) ? issue : best));
      const rest = issues.length - 1;
      return { issues, current: nearest, message: nearest.message + (rest ? `（ほか${rest}件）` : '') };
    }
    return { issues, current: null, message: hintFor(parsed.rows[current], parsed.lines[current]) };
  }

  // リスト項目の行を分解する。offset は項目の文字が始まる位置（子の項目はここまで字下げする）
  function readItem(line) {
    const { depth, body } = splitQuote(line);
    const quote = line.slice(0, line.length - body.length);
    const space = body.match(/^\s*/)[0];
    const indent = space.replace(/\t/g, '    ').length;
    const rest = body.slice(space.length);
    const [, marker, number, gap] = rest.match(/^((?:[-*+]|(\d{1,9})[.)]))(\s*)/) || [];
    const offset = marker ? indent + marker.length + (gap.length > 4 ? 1 : gap.length || 1) : indent;
    return { depth, quote, indent, rest, number, offset };
  }

  // from〜to 行のリスト項目を1階層動かした行を返す。リストでなければ null、動かせなければ元のまま
  function shiftItems(text, from, to, outdent) {
    const { lines, rows } = parse(text);
    const first = readItem(lines[from]);
    if (rows[from].kind !== 'list') return null;
    const selected = lines.slice(from, to + 1);

    // 上にある同じリストの項目を、近い順に見る
    const above = [];
    for (let i = from - 1; i >= 0 && rows[i].depth === first.depth; i--) {
      const item = readItem(lines[i]);
      if (rows[i].kind === 'list') above.push(item);
      else if (rows[i].kind !== 'blank' && !item.indent && (rows[i].kind !== 'text' || rows[i - 1]?.kind === 'blank')) break;
    }

    const base = outdent
      ? above.find((item) => item.indent < first.indent)
      : above.find((item) => item.indent <= first.indent);
    const target = outdent ? base?.indent ?? 0 : base?.offset ?? first.indent;
    const delta = target - first.indent;
    if (outdent ? delta >= 0 : delta <= 0) return selected;

    // 移動先の兄弟に番号を続ける。兄弟がいなければ 1 から（1 以外は段落の続きと見なされる環境がある）
    const parentAt = above.findIndex((item) => item.indent < target);
    const siblings = parentAt < 0 ? above : above.slice(0, parentAt);
    const sibling = siblings.find((item) => item.indent === target);
    let number = sibling?.number ? Number(sibling.number) + 1 : 1;

    return selected.map((line, index) => {
      const { quote, indent, rest, number: own } = readItem(line);
      if (!rest) return line;
      const renumber = own && indent === first.indent && rows[from + index].kind === 'list';
      return quote + ' '.repeat(Math.max(0, indent + delta)) + (renumber ? rest.replace(/^\d+/, String(number++)) : rest);
    });
  }

  return { parse, findIssues, describe, shiftItems };
})();
