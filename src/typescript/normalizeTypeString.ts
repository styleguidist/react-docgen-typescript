/**
 * Normalizes the order of union members in a type string to the order used by
 * TypeScript 7 (the native implementation).
 *
 * The classic implementation (TypeScript <= 6) prints union members in type creation order,
 * which usually follows the source (`"sm" | "lg"`). TypeScript 7 prints them in a
 * deterministic order (`"lg" | "sm"`): primitive keywords first, then string literals sorted
 * by value, number literals sorted numerically, bigint literals, booleans, and then all other
 * types. `null` and `undefined` are always printed last.
 *
 * Only members whose kind can be identified from the text are reordered; all other members
 * keep their relative order. The transformation is idempotent, so applying it to TypeScript 7
 * output is a no-op for the members it handles.
 */

const OTHER_RANK = 1 << 30;
const NULLISH_RANK = OTHER_RANK + 1;

// Ranks mirror the TypeScript 7 `TypeFlags` values the native checker sorts by.
const KEYWORD_RANKS: { [keyword: string]: number } = {
  any: 1,
  unknown: 2,
  void: 16,
  string: 32,
  number: 64,
  bigint: 128,
  symbol: 512,
  boolean: 8192, // `true | false`, i.e. boolean literals
  true: 8192,
  false: 8192,
  'unique symbol': 16384,
  object: 131072,
  never: 262144,
  null: NULLISH_RANK,
  undefined: NULLISH_RANK
};

const STRING_LITERAL_RANK = 1024;
const NUMBER_LITERAL_RANK = 2048;
const BIGINT_LITERAL_RANK = 4096;

const NUMBER_LITERAL = /^-?(?:\d+(?:\.\d+)?(?:e[+-]?\d+)?|Infinity)$/i;
const BIGINT_LITERAL = /^-?\d+n$/;

const OPENING: { [char: string]: string } = {
  '(': ')',
  '[': ']',
  '{': '}',
  '<': '>'
};
const CLOSING = new Set([')', ']', '}', '>']);

class UnsupportedTypeString extends Error {}

/** Returns the index just after the string literal starting at `start`. */
function skipString(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  let templateDepth = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && char === '$' && text[i + 1] === '{') {
      templateDepth++;
      i += 2;
      continue;
    }
    if (quote === '`' && char === '}' && templateDepth > 0) {
      templateDepth--;
    } else if (char === quote && templateDepth === 0) {
      return i + 1;
    }
    i++;
  }
  throw new UnsupportedTypeString();
}

function isArrow(text: string, index: number) {
  return text[index] === '>' && text[index - 1] === '=';
}

/** Returns the index of the bracket closing the one at `start`. */
function findClosing(text: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === '`') {
      i = skipString(text, i);
      continue;
    }
    if (OPENING[char]) {
      depth++;
    } else if (CLOSING.has(char) && !isArrow(text, i)) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  throw new UnsupportedTypeString();
}

interface TopLevelScan {
  /** Positions of top-level `|` separators. */
  unions: number[];
  /** Positions of top-level `,` / `;` separators. */
  lists: number[];
  /** Position of the first top-level `:`, if any. */
  colon: number;
  /** Position of the first top-level `=>`, if any (index of `=`). */
  arrow: number;
  hasConditional: boolean;
}

function scanTopLevel(text: string): TopLevelScan {
  const scan: TopLevelScan = {
    unions: [],
    lists: [],
    colon: -1,
    arrow: -1,
    hasConditional: false
  };
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === '`') {
      i = skipString(text, i);
      continue;
    }
    if (OPENING[char]) {
      i = findClosing(text, i) + 1;
      continue;
    }
    if (CLOSING.has(char) && !isArrow(text, i)) {
      throw new UnsupportedTypeString();
    }
    if (char === '|') {
      scan.unions.push(i);
    } else if (char === ',' || char === ';') {
      scan.lists.push(i);
    } else if (char === ':' && scan.colon === -1) {
      scan.colon = i;
    } else if (char === '=' && text[i + 1] === '>' && scan.arrow === -1) {
      scan.arrow = i;
    } else if (char === '?' && text[i + 1] !== ':') {
      // `a?: T` is an optional member; any other `?` is a conditional type.
      scan.hasConditional = true;
    }
    i++;
  }
  return scan;
}

function splitAt(text: string, positions: number[]): string[] {
  const parts: string[] = [];
  let start = 0;
  for (const position of positions) {
    parts.push(text.slice(start, position));
    start = position + 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Keeps the whitespace around `text` while normalizing its content. */
function preserveWhitespace(
  text: string,
  normalize: (trimmed: string) => string
) {
  const leading = text.match(/^\s*/)![0];
  const trailing = text.slice(leading.length).match(/\s*$/)![0];
  const content = text.slice(leading.length, text.length - trailing.length);
  return content ? leading + normalize(content) + trailing : text;
}

interface RankedMember {
  text: string;
  rank: number;
  index: number;
}

function rankMember(text: string, index: number): RankedMember {
  if (KEYWORD_RANKS.hasOwnProperty(text)) {
    return { text, rank: KEYWORD_RANKS[text], index };
  }
  if (
    text[0] === '"' &&
    text.length > 1 &&
    skipString(text, 0) === text.length
  ) {
    return { text, rank: STRING_LITERAL_RANK, index };
  }
  if (NUMBER_LITERAL.test(text)) {
    return { text, rank: NUMBER_LITERAL_RANK, index };
  }
  if (BIGINT_LITERAL.test(text)) {
    return { text, rank: BIGINT_LITERAL_RANK, index };
  }
  return { text, rank: OTHER_RANK, index };
}

function decodeStringLiteral(text: string): string {
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(1, -1);
  }
}

function compareCodeUnits(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareMembers(a: RankedMember, b: RankedMember): number {
  if (a.rank !== b.rank) {
    return a.rank - b.rank;
  }
  if (a.rank === STRING_LITERAL_RANK) {
    const result = compareCodeUnits(
      decodeStringLiteral(a.text),
      decodeStringLiteral(b.text)
    );
    if (result !== 0) {
      return result;
    }
  } else if (a.rank === NUMBER_LITERAL_RANK) {
    const result = Number(a.text) - Number(b.text);
    if (result !== 0) {
      return result;
    }
  } else if (a.rank === BIGINT_LITERAL_RANK) {
    const x = BigInt(a.text.slice(0, -1));
    const y = BigInt(b.text.slice(0, -1));
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return a.index - b.index;
}

/** Sorts union members in TypeScript 7 order. */
export function sortUnionMembers(members: readonly string[]): string[] {
  return sortByUnionOrder(members, member => member);
}

/** Sorts items describing union members (by their type text) in TypeScript 7 order. */
export function sortByUnionOrder<T>(
  items: readonly T[],
  getTypeText: (item: T) => string
): T[] {
  return items
    .map((item, index) => ({
      item,
      member: rankMember(getTypeText(item), index)
    }))
    .sort((a, b) => compareMembers(a.member, b.member))
    .map(({ item }) => item);
}

/** Normalizes a full type (possibly a union). */
function normalizeType(text: string): string {
  const scan = scanTopLevel(text);
  if (scan.hasConditional) {
    return text;
  }
  if (scan.arrow !== -1) {
    // A function type: `(params) => ReturnType`. The return type extends to the end.
    const head = text.slice(0, scan.arrow);
    const tail = text.slice(scan.arrow + 2);
    return (
      normalizeOperand(head) + '=>' + preserveWhitespace(tail, normalizeType)
    );
  }
  if (scan.unions.length === 0) {
    return normalizeOperand(text);
  }
  const members = splitAt(text, scan.unions).map(member => member.trim());
  if (members.some(member => !member)) {
    throw new UnsupportedTypeString();
  }
  return sortUnionMembers(members.map(normalizeOperand)).join(' | ');
}

/** Normalizes everything nested inside the brackets of a single (non-union) type. */
function normalizeOperand(text: string): string {
  let result = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === '`') {
      const end = skipString(text, i);
      result += text.slice(i, end);
      i = end;
      continue;
    }
    if (OPENING[char]) {
      const end = findClosing(text, i);
      result += char + normalizeList(text.slice(i + 1, end)) + text[end];
      i = end + 1;
      continue;
    }
    result += char;
    i++;
  }
  return result;
}

/** Normalizes the content of brackets: type arguments, parameters, members or a type. */
function normalizeList(text: string): string {
  const scan = scanTopLevel(text);
  if (scan.lists.length === 0 && scan.colon === -1) {
    return preserveWhitespace(text, normalizeType);
  }
  const separators = scan.lists.map(position => text[position]);
  const items = splitAt(text, scan.lists).map(item =>
    preserveWhitespace(item, normalizeListItem)
  );
  return items.reduce(
    (joined, item, index) =>
      index === 0 ? item : joined + separators[index - 1] + item,
    ''
  );
}

/** Normalizes `name: Type`, `name?: Type`, `[key: K]: Type` or a bare type. */
function normalizeListItem(text: string): string {
  const scan = scanTopLevel(text);
  if (scan.colon === -1 || (scan.arrow !== -1 && scan.arrow < scan.colon)) {
    return normalizeType(text);
  }
  const name = text.slice(0, scan.colon);
  const type = text.slice(scan.colon + 1);
  return normalizeOperand(name) + ':' + preserveWhitespace(type, normalizeType);
}

export function normalizeTypeString(typeString: string): string {
  try {
    return preserveWhitespace(typeString, normalizeType);
  } catch (error) {
    if (error instanceof UnsupportedTypeString) {
      return typeString;
    }
    throw error;
  }
}
