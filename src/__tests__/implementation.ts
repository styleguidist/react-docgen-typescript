import * as parser from '../parser';

/**
 * The TypeScript implementation the test suite runs against.
 * Set `REACT_DOCGEN_TS=native` to run every test with `typescript: 'native'`.
 */
export const implementation: parser.TypeScriptImplementation =
  process.env.REACT_DOCGEN_TS === 'native' ? 'native' : 'classic';

export const isNative = implementation === 'native';

function withImplementation(
  parserOpts?: parser.ParserOptions
): parser.ParserOptions {
  return { typescript: implementation, ...parserOpts };
}

export function parse(
  filePathOrPaths: string | string[],
  parserOpts?: parser.ParserOptions
) {
  return parser.parse(filePathOrPaths, withImplementation(parserOpts));
}

export function withDefaultConfig(parserOpts?: parser.ParserOptions) {
  return parser.withDefaultConfig(withImplementation(parserOpts));
}

export function withCustomConfig(
  tsconfigPath: string,
  parserOpts: parser.ParserOptions
) {
  return parser.withCustomConfig(tsconfigPath, withImplementation(parserOpts));
}
