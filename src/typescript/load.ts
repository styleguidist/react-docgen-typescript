/**
 * Finds the TypeScript implementation to run against.
 *
 * Resolution order:
 *   1. `@typescript/native` - an npm alias, e.g. `"@typescript/native": "npm:typescript@^7.1.2"`.
 *      This lets a project keep a `typescript` 6 install side by side.
 *   2. `typescript` - the regular package.
 *
 * The version that was found decides the implementation: 7.1+ is the native (Go)
 * implementation, 6.x the classic (JavaScript) one. There is no option to choose.
 *
 * The native API is published as ES modules, so it is loaded with `require(esm)`
 * (Node.js 20.19+ / 22.12+).
 */

export type TypeScriptKind = 'classic' | 'native';

export interface NativeTypeScript {
  /** The package specifier the API was loaded from. */
  readonly packageName: string;
  readonly version: string;
  /** `<package>/sync` - API, Program, Checker, flag enums. */
  readonly sync: any;
  /** `<package>/ast` - SyntaxKind, node guards and AST utilities. */
  readonly ast: any;
}

export interface LoadedTypeScript {
  readonly kind: TypeScriptKind;
  readonly packageName: string;
  readonly version: string;
  /** Only set when `kind` is `native`. */
  readonly native?: NativeTypeScript;
}

const DEFAULT_PACKAGE_CANDIDATES = ['@typescript/native', 'typescript'];

const MIN_NATIVE_MAJOR = 7;
const MIN_NATIVE_MINOR = 1;
const CLASSIC_MAJOR = 6;

let packageCandidates = DEFAULT_PACKAGE_CANDIDATES;
let cached: LoadedTypeScript | undefined;

/**
 * Restricts the packages that are tried, or restores the default with no argument.
 * Meant for tests: it is not part of the public API.
 */
export function setPackageCandidates(candidates?: string[]) {
  packageCandidates = candidates || DEFAULT_PACKAGE_CANDIDATES;
  cached = undefined;
}

function parseVersion(version: string): [number, number] {
  const [major, minor] = version.split('.').map(part => parseInt(part, 10));
  return [major, minor];
}

function isNativeVersion(version: string): boolean {
  const [major, minor] = parseVersion(version);
  return (
    major > MIN_NATIVE_MAJOR ||
    (major === MIN_NATIVE_MAJOR && minor >= MIN_NATIVE_MINOR)
  );
}

function isClassicVersion(version: string): boolean {
  return parseVersion(version)[0] === CLASSIC_MAJOR;
}

function isModuleNotFound(error: any, packageName: string): boolean {
  return (
    !!error &&
    (error.code === 'MODULE_NOT_FOUND' ||
      error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') &&
    String(error.message).includes(packageName)
  );
}

function requireNative(packageName: string, version: string): NativeTypeScript {
  try {
    return {
      packageName,
      version,
      sync: require(`${packageName}/sync`),
      ast: require(`${packageName}/ast`)
    };
  } catch (caught) {
    const error = caught as NodeJS.ErrnoException;
    if (error && error.code === 'ERR_REQUIRE_ESM') {
      throw new Error(
        `react-docgen-typescript: "${packageName}@${version}" is an ES module package and ` +
          `cannot be loaded by Node.js ${process.version}. ` +
          'TypeScript 7 requires Node.js 20.19+ or 22.12+.'
      );
    }
    throw error;
  }
}

export function loadTypeScript(): LoadedTypeScript {
  if (cached) {
    return cached;
  }

  const problems: string[] = [];

  for (const packageName of packageCandidates) {
    let version: string;
    try {
      version = require(`${packageName}/package.json`).version;
    } catch (error) {
      if (isModuleNotFound(error, packageName)) {
        problems.push(`"${packageName}" is not installed`);
        continue;
      }
      throw error;
    }

    if (isNativeVersion(version)) {
      cached = {
        kind: 'native',
        packageName,
        version,
        native: requireNative(packageName, version)
      };
      return cached;
    }

    if (isClassicVersion(version)) {
      cached = { kind: 'classic', packageName, version };
      return cached;
    }

    problems.push(
      `"${packageName}" is version ${version}, but 6.x or ${MIN_NATIVE_MAJOR}.${MIN_NATIVE_MINOR}+ is required`
    );
  }

  throw new Error(
    'react-docgen-typescript: no supported TypeScript found ' +
      `(${problems.join(
        '; '
      )}). Install "typescript" 6.x or 7.1+, or install ` +
      'TypeScript 7.1+ side by side with `npm install -D @typescript/native@npm:typescript@^7.1.2`.'
  );
}

export function loadNativeTypeScript(): NativeTypeScript {
  const loaded = loadTypeScript();
  if (!loaded.native) {
    throw new Error(
      `react-docgen-typescript: "${loaded.packageName}@${loaded.version}" is not TypeScript 7.1+.`
    );
  }
  return loaded.native;
}
