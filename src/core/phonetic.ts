// Daitch-Mokotoff Soundex for name-variant search ("Sullivan" finds "Sullavan", "Nowak" finds "Novak").
//
// The coding table follows the published Daitch-Mokotoff chart (Avotaynu / JewishGen "Soundex Coding" table):
// - a code has six digits, padded with zeros;
// - each letter group has three codes: at the start of the name, before a vowel, and anywhere else;
// - the longest letter group that matches is used ("schtsch" before "sch" before "s");
// - a group with an empty code is not coded, and it separates the sounds either side of it;
// - two adjacent sounds with the same code are coded once, except MN and NM, which are always 66;
// - some groups have two possible sounds (CH, CK, C, J, RZ/RS, Polish ą and ę, Romanian ţ). Each reading is
//   followed, so one name can have several codes.
// tests/phonetic.test.ts checks the table against the examples printed with the chart.

type Rule = readonly [start: string, beforeVowel: string, other: string];

// "pattern pattern ...": [start, before a vowel, otherwise]. "" = not coded, "a|b" = both readings are kept.
const TABLE: Record<string, Rule> = {
  'ai aj ay': ['0', '1', ''],
  'au': ['0', '7', ''],
  'ą': ['', '', '6|'],
  'a': ['0', '', ''],
  'b': ['7', '7', '7'],
  'chs': ['5', '54', '54'],
  'ch': ['5|4', '5|4', '5|4'],
  'ck': ['5|45', '5|45', '5|45'],
  'cz cs csz czs': ['4', '4', '4'],
  'c': ['5|4', '5|4', '5|4'],
  'drz drs': ['4', '4', '4'],
  'ds dsh dsz': ['4', '4', '4'],
  'dz dzh dzs': ['4', '4', '4'],
  'd dt': ['3', '3', '3'],
  'ei ej ey': ['0', '1', ''],
  'eu': ['1', '1', ''],
  'ę': ['', '', '6|'],
  'e': ['0', '', ''],
  'fb': ['7', '7', '7'],
  'f': ['7', '7', '7'],
  'g': ['5', '5', '5'],
  'h': ['5', '5', ''],
  'ia ie io iu': ['1', '', ''],
  'i': ['0', '', ''],
  'j': ['1|4', '|4', '|4'],
  'ks': ['5', '54', '54'],
  'kh': ['5', '5', '5'],
  'k': ['5', '5', '5'],
  'l': ['8', '8', '8'],
  'mn': ['66', '66', '66'],
  'm': ['6', '6', '6'],
  'nm': ['66', '66', '66'],
  'n': ['6', '6', '6'],
  'oi oj oy': ['0', '1', ''],
  'o': ['0', '', ''],
  'p pf ph': ['7', '7', '7'],
  'q': ['5', '5', '5'],
  'rz rs': ['94|4', '94|4', '94|4'],
  'r': ['9', '9', '9'],
  'schtsch schtsh schtch': ['2', '4', '4'],
  'sch': ['4', '4', '4'],
  'shtch shch shtsh': ['2', '4', '4'],
  'sht scht schd': ['2', '43', '43'],
  'sh': ['4', '4', '4'],
  'stch stsch sc': ['2', '4', '4'],
  'strz strs stsh': ['2', '4', '4'],
  'st': ['2', '43', '43'],
  'szcz szcs': ['2', '4', '4'],
  'szt shd szd sd': ['2', '43', '43'],
  'sz': ['4', '4', '4'],
  's': ['4', '4', '4'],
  'tch ttch ttsch': ['4', '4', '4'],
  'th': ['3', '3', '3'],
  'trz trs': ['4', '4', '4'],
  'tsch tsh': ['4', '4', '4'],
  'ts tts ttsz tc': ['4', '4', '4'],
  'tz ttz tzs tsz': ['4', '4', '4'],
  't': ['3', '3', '3'],
  'ţ': ['3|4', '3|4', '3|4'],
  'ui uj uy': ['0', '1', ''],
  'u ue': ['0', '', ''],
  'v': ['7', '7', '7'],
  'w': ['7', '7', '7'],
  'x': ['5', '54', '54'],
  'y': ['1', '', ''],
  'zdz zdzh zhdzh': ['2', '4', '4'],
  'zd zhd': ['2', '43', '43'],
  'zh zs zsch zsh': ['4', '4', '4'],
  'z': ['4', '4', '4'],
};
const RULES = new Map<string, Rule>(Object.entries(TABLE).flatMap(([pats, r]) => pats.split(' ').map((p) => [p, r] as [string, Rule])));
const MAX_PATTERN = Math.max(...[...RULES.keys()].map((k) => k.length));
const CODE_LEN = 6;
const MAX_BRANCHES = 64;

/** Bump when the coding changes, so stored codes are rebuilt. */
export const PHONETIC_VERSION = 1;

/** Lowercase letters only. Keeps ą, ę and ţ (they have their own codes); every other accent is dropped. */
export function foldLetters(s: string): string {
  return s.normalize('NFC').toLowerCase()
    .replace(/[țţ]/g, 'ţ')
    .replace(/[^ąęţ]+/g, (run) => run.normalize('NFD').replace(/\p{M}/gu, ''))
    .replace(/ł/g, 'l').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/þ/g, 'th').replace(/ð/g, 'd');
}

/** Daitch-Mokotoff codes of one word, sorted. Empty when the word has no codable letters. */
export function daitchMokotoff(word: string): string[] {
  const s = foldLetters(word).replace(/[^a-ząęţ]/g, '');
  if (!s) return [];
  // Each branch is one reading: the digits so far and the code of the previous letter group.
  let branches: { code: string; last: string | null }[] = [{ code: '', last: null }];
  for (let i = 0; i < s.length;) {
    let rule: Rule | undefined;
    let len = Math.min(MAX_PATTERN, s.length - i);
    for (; len > 0; len--) if ((rule = RULES.get(s.slice(i, i + len)))) break;
    if (!rule) { i++; continue; }
    const next = s[i + len];
    const column = i === 0 ? 0 : next !== undefined && 'aeiou'.includes(next) ? 1 : 2;
    // M directly followed by N (or N by M) is never merged with its neighbour.
    const force = i > 0 && ((s[i - 1] === 'm' && s[i] === 'n') || (s[i - 1] === 'n' && s[i] === 'm'));
    const seen = new Map<string, { code: string; last: string | null }>();
    for (const b of branches) {
      for (const alt of rule[column].split('|')) {
        const append = b.last === null || !b.last.endsWith(alt) || force;
        const code = append ? (b.code + alt).slice(0, CODE_LEN) : b.code;
        if (seen.size < MAX_BRANCHES) seen.set(`${code}/${alt}`, { code, last: alt });
      }
    }
    branches = [...seen.values()];
    i += len;
  }
  return [...new Set(branches.map((b) => b.code.padEnd(CODE_LEN, '0')))].sort();
}

// One spelling fold on top of the standard table. Latin and Scandinavian spellings write the same sound as
// "qu" or "kv" / "qv" (Lindquist, Lindkvist, Lindqvist). The chart codes U as a vowel and V as 7, so plain
// Daitch-Mokotoff keeps them apart. A word with "qu" before a vowel is also coded as if written "kv".
const spellings = (word: string) => {
  const kv = word.replace(/qu(?=[aeiouy])/g, 'kv');
  return kv === word ? [word] : [word, kv];
};

/** Words of a name or query, folded, at least two letters long. */
export function nameWords(text: string): string[] {
  return foldLetters(text).split(/[^a-ząęţ]+/).filter((w) => w.length >= 2);
}

/** Every code for every word of a name or a query word (Daitch-Mokotoff plus the qu/kv fold). */
export function phoneticCodes(text: string): string[] {
  const out = new Set<string>();
  for (const w of nameWords(text)) for (const v of spellings(w)) for (const c of daitchMokotoff(v)) out.add(c);
  return [...out].sort();
}
