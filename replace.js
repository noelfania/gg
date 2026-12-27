/* 交換の時期の計算（DOM は使わない）。日付は 'YYYY-MM-DD' の文字列
 * entry = { name, every, unit, last }: last に交換し、every × unit ごとに交換する */
const ReplaceCycle = (() => {
  const UNITS = ['日', '週', 'か月', '年'];
  const NOTICE_DAYS = 7; // 何日前から知らせるか
  const DAY = 86400000;

  // 正しい日付なら UTC のミリ秒、そうでなければ null
  function parse(text) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text || '');
    if (!match) return null;
    const [year, month, day] = match.slice(1).map(Number);
    const time = Date.UTC(year, month - 1, day);
    return format(time) === text ? time : null;
  }

  const format = (time) => new Date(time).toISOString().slice(0, 10);

  // 月末は、その月の最後の日に合わせる（1/31 の1か月後は2月の末日）
  function addMonths(time, months) {
    const date = new Date(time);
    const first = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1);
    const target = new Date(first);
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    return first + (Math.min(date.getUTCDate(), lastDay) - 1) * DAY;
  }

  const isEvery = (value) => Number.isInteger(value) && value >= 1 && value <= 999;

  // 次に交換する日。計算できなければ null
  function nextDate(entry) {
    const last = parse(entry?.last);
    if (last === null || !isEvery(entry.every)) return null;
    const { every, unit } = entry;
    if (unit === '日') return format(last + every * DAY);
    if (unit === '週') return format(last + every * 7 * DAY);
    if (unit === 'か月') return format(addMonths(last, every));
    if (unit === '年') return format(addMonths(last, every * 12));
    return null;
  }

  // 交換日までの日数。過ぎていればマイナス
  function daysLeft(entry, today) {
    const next = nextDate(entry);
    return next === null ? null : Math.round((parse(next) - parse(today)) / DAY);
  }

  // 知らせる時期になったもの。急ぐ順
  function due(items, today) {
    return items
      .flatMap((item) => (Array.isArray(item.replace) ? item.replace : []).map((entry) => ({ item, entry, next: nextDate(entry), days: daysLeft(entry, today) })))
      .filter(({ days }) => days !== null && days <= NOTICE_DAYS)
      .sort((a, b) => a.days - b.days);
  }

  function daysText(days) {
    if (days > 0) return `あと${days}日で交換`;
    return days === 0 ? '今日が交換日' : `交換日を${-days}日過ぎています`;
  }

  return { UNITS, parse, isEvery, nextDate, daysLeft, due, daysText };
})();
