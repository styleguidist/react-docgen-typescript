import { assert } from 'chai';
import { normalizeTypeString } from '../typescript/normalizeTypeString';

describe('normalizeTypeString', () => {
  // Pairs of (TypeScript 6 output, TypeScript 7 output) for the same types.
  const cases: [string, string][] = [
    [
      '"b" | 2 | "a" | 1 | 10 | "c" | null | undefined',
      '"a" | "b" | "c" | 1 | 2 | 10 | null | undefined'
    ],
    ['string | number | boolean', 'string | number | boolean'],
    ['E.A | "z" | "y"', '"y" | "z" | E.A'],
    ['("q" | "p")[] | "m" | "l"', '"l" | "m" | ("p" | "q")[]'],
    ['boolean | "x"', '"x" | boolean'],
    ['"a" | -1 | 3 | "B" | "A"', '"A" | "B" | "a" | -1 | 3'],
    [
      '{ x: "k" | "j"; } | ((v: "m" | "n") => void)',
      '{ x: "j" | "k"; } | ((v: "m" | "n") => void)'
    ],
    ['T | Zeta | "q"', '"q" | T | Zeta'],
    ['bigint | symbol | void', 'void | bigint | symbol'],
    [
      'object | "a" | unknown[] | never[] | Date',
      '"a" | object | unknown[] | never[] | Date'
    ],
    [
      '`x${string}` | "w" | Uppercase<string>',
      '"w" | `x${string}` | Uppercase<string>'
    ],
    [
      '"a" | "é" | "e" | "Z" | "10" | "9"',
      '"10" | "9" | "Z" | "a" | "e" | "é"'
    ],
    ['0 | 0.5 | -2 | 1000', '-2 | 0 | 0.5 | 1000'],
    ['Pick<Todo, "title" | "completed">', 'Pick<Todo, "completed" | "title">'],
    [
      '(a: string, b?: "y" | "x") => Promise<"d" | "c">',
      '(a: string, b?: "x" | "y") => Promise<"c" | "d">'
    ]
  ];

  cases.forEach(([classic, native]) => {
    it(`normalizes ${classic}`, () => {
      assert.equal(normalizeTypeString(classic), native);
    });

    it(`keeps ${native}`, () => {
      assert.equal(normalizeTypeString(native), native);
    });
  });

  it('treats the return type of a function type as one type', () => {
    assert.equal(normalizeTypeString('() => "b" | "a"'), '() => "a" | "b"');
  });

  it('leaves conditional types untouched', () => {
    const type = 'T extends "b" | "a" ? X : Y';
    assert.equal(normalizeTypeString(type), type);
  });

  it('leaves unparseable types untouched', () => {
    const type = 'Foo<"b" | "a"';
    assert.equal(normalizeTypeString(type), type);
  });
});
