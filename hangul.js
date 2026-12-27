/* ハングル（두벌식）の組み立て。it-gmtl-key2gksrmf の hangulEngine.ts を移植（DOM には触れない） */
window.Hangul = (() => {
  const KEYS = 'rRseEfaqQtTdwWczxvgkoiOjpuPhynbml';
  const JAMO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅛㅜㅠㅡㅣ';
  const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
  const JONG = 'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
  const PAIRS = {
    ㄱㅅ: 'ㄳ', ㄴㅈ: 'ㄵ', ㄴㅎ: 'ㄶ', ㄹㄱ: 'ㄺ', ㄹㅁ: 'ㄻ', ㄹㅂ: 'ㄼ', ㄹㅅ: 'ㄽ', ㄹㅌ: 'ㄾ', ㄹㅍ: 'ㄿ', ㄹㅎ: 'ㅀ', ㅂㅅ: 'ㅄ',
    ㅗㅏ: 'ㅘ', ㅗㅐ: 'ㅙ', ㅗㅣ: 'ㅚ', ㅜㅓ: 'ㅝ', ㅜㅔ: 'ㅞ', ㅜㅣ: 'ㅟ', ㅡㅣ: 'ㅢ',
  };
  const SPLIT = Object.fromEntries(Object.entries(PAIRS).map(([pair, joined]) => [joined, pair]));

  function build(cho, jung, jong) {
    if (!cho || !jung) return cho + jung + jong;
    return String.fromCodePoint(0xac00 + (CHO.indexOf(cho) * 21 + JUNG.indexOf(jung)) * 28 + (jong ? JONG.indexOf(jong) + 1 : 0));
  }

  // 英字キーの並び（例: gksrmf）をハングル（한글）にする
  function convert(keys) {
    let out = '';
    let cho = '';
    let jung = '';
    let jong = ''; // 初声なしで jong だけのときは、ㄳ のような子音の連なり
    const flush = () => {
      out += build(cho, jung, jong);
      cho = jung = jong = '';
    };

    for (const key of keys) {
      const jamo = JAMO[KEYS.indexOf(key)];
      if (!jamo) {
        flush();
        out += key;
      } else if (CHO.includes(jamo)) {
        if (cho && jung && !jong && JONG.includes(jamo)) jong = jamo;
        else if (cho && jung && PAIRS[jong + jamo]) jong = PAIRS[jong + jamo];
        else if (cho && !jung && PAIRS[cho + jamo]) {
          jong = PAIRS[cho + jamo];
          cho = '';
        } else {
          flush();
          cho = jamo;
        }
      } else {
        if (jong) {
          // 終声の最後の子音は、次の母音の初声になる
          const pair = SPLIT[jong] || jong;
          jong = pair.slice(0, -1);
          flush();
          cho = pair.slice(-1);
        }
        if (jung && PAIRS[jung + jamo]) jung = PAIRS[jung + jamo];
        else {
          if (jung) flush();
          jung = jamo;
        }
      }
    }
    flush();
    return out;
  }

  // 入力中の1文字ぶんのキーだけを覚えておく
  class Composer {
    keys = '';

    // 確定した文字 committed と、まだ組み立て中の文字 composing を返す
    feed(key) {
      this.keys += key;
      const chars = [...convert(this.keys)];
      const composing = chars.pop();
      if (chars.length) {
        while (convert(this.keys) !== composing) this.keys = this.keys.slice(1);
      }
      return { committed: chars.join(''), composing };
    }

    // 字母を1つ消し、残りを返す
    back() {
      this.keys = this.keys.slice(0, -1);
      return convert(this.keys);
    }
  }

  // 物理キーの位置で判定するので、OS のキーボード配列に左右されない
  function keyFromCode(code, shift) {
    const letter = /^Key([A-Z])$/.exec(code)?.[1];
    if (!letter) return null;
    return shift && 'REQTWOP'.includes(letter) ? letter : letter.toLowerCase();
  }

  return { convert, Composer, keyFromCode };
})();
