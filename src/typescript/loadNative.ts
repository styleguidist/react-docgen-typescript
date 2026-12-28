/**
 * Loads the TypeScript 7.1+ native API.
 *
 * Resolution order:
 *   1. `@typescript/native` - an npm alias, e.g. `"@typescript/native": "npm:typescript@7.1.1-rc"`.
 *      This lets a project keep a classic `typescript` install side by side.
 *   2. `typescript` - when the installed package itself is 7.1 or newer.
 *
 * The native API is published as ES modules, so it is loaded with `require(esm)`
 * (Node.js 20.19+ / 22.12+).
 */

export interface NativeTypeScript {
  /** The package specifier the API was loaded from. */
  readonly packageName: string;
  readonly version: string;
  /** `<package>/sync` - API, Program, Checker, flag enums. */
  readonly sync: any;
  /** `<package>/ast` - SyntaxKind, node guards and AST utilities. */
  readonly ast: any;
}

export const NATIVE_PACKAGE_CANDIDATES = ['@typescript/native', 'typescript'];

const MIN_MAJOR = 7;
const MIN_MINOR = 1;

let cached: NativeTypeScript | undefined;

function isSupportedVersion(version: string): boolean {
  const [major, minor] = version.split('.').map(part => parseInt(part, 10));
  return major > MIN_MAJOR || (major === MIN_MAJOR && minor >= MIN_MINOR);
}

function isModuleNotFound(error: any, packageName: string): boolean {
  return (
    !!error &&
    (error.code === 'MODULE_NOT_FOUND' ||
      error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') &&
    String(error.message).includes(packageName)
  );
}

export function loadNativeTypeScript(): NativeTypeScript {
  if (cached) {
    return cached;
  }

  const problems: string[] = [];

  for (const packageName of NATIVE_PACKAGE_CANDIDATES) {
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

    if (!isSupportedVersion(version)) {
      problems.push(
        `"${packageName}" is version ${version}, but ${MIN_MAJOR}.${MIN_MINOR}+ is required`
      );
      continue;
    }

    let sync: any;
    let ast: any;
    try {
      sync = require(`${packageName}/sync`);
      ast = require(`${packageName}/ast`);
    } catch (caught) {
      const error = caught as NodeJS.ErrnoException;
      if (error && error.code === 'ERR_REQUIRE_ESM') {
        throw new Error(
          `react-docgen-typescript: "${packageName}@${version}" is an ES module package and ` +
            `cannot be loaded by Node.js ${process.version}. ` +
            'The native TypeScript API requires Node.js 20.19+ or 22.12+.'
        );
      }
      throw error;
    }

    cached = { packageName, version, sync, ast };
    return cached;
  }

  throw new Error(
    'react-docgen-typescript: `typescript: "native"` requires TypeScript 7.1+ ' +
      `(${problems.join(
        '; '
      )}). Install it side by side with your current TypeScript using ` +
      '`npm install -D @typescript/native@npm:typescript@^7.1`, or upgrade "typescript" to 7.1+.'
  );
}
