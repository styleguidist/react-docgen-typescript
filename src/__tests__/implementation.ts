import * as parser from '../parser';
import { loadTypeScript, setPackageCandidates } from '../typescript/load';

export type Implementation = 'classic' | 'native';

const PACKAGES: Record<Implementation, string[]> = {
  classic: ['typescript'],
  native: ['@typescript/native']
};

/**
 * Runs `fn` with the loader restricted to the packages of one implementation.
 * The library picks an implementation by what is installed, so tests that need
 * a specific one hide the other package.
 */
export function withImplementation<T>(
  implementation: Implementation,
  fn: () => T
): T {
  setPackageCandidates(PACKAGES[implementation]);
  try {
    return fn();
  } finally {
    setPackageCandidates(PACKAGES[suite]);
  }
}

/**
 * The implementation the test suite runs against.
 * Set `REACT_DOCGEN_TS=native` to run every test against TypeScript 7.
 */
export const suite: Implementation =
  process.env.REACT_DOCGEN_TS === 'native' ? 'native' : 'classic';

setPackageCandidates(PACKAGES[suite]);

export const isNative = suite === 'native';

export function loadedKind() {
  return loadTypeScript().kind;
}

export const parse = parser.parse;
export const withDefaultConfig = parser.withDefaultConfig;
export const withCustomConfig = parser.withCustomConfig;
