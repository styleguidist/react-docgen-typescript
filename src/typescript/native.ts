import * as path from 'path';
// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

import { ParserHost, TsApi, TsChecker } from './api';
import { loadNativeTypeScript, NativeTypeScript } from './load';

/*
 * The parser is written against the TypeScript 7 object model, so the native API's own
 * symbols, types and signatures are handed to it as they are. This file only starts the
 * native process and exposes the value-level helpers (`SyntaxKind`, `isX` guards, ...).
 */

type NativeObject = any;

function createNativeTsApi(native: NativeTypeScript): TsApi {
  const { ast, sync } = native;
  return ({
    SyntaxKind: ast.SyntaxKind,
    ModifierFlags: ast.ModifierFlags,
    SymbolFlags: sync.SymbolFlags,
    TypeFlags: sync.TypeFlags,
    ObjectFlags: sync.ObjectFlags,
    getCombinedModifierFlags: ast.getCombinedModifierFlags,
    getNameOfDeclaration: ast.getNameOfDeclaration,
    isArrowFunction: ast.isArrowFunction,
    isBindingElement: ast.isBindingElement,
    isCallExpression: ast.isCallExpression,
    isClassDeclaration: ast.isClassDeclaration,
    isExportAssignment: ast.isExportAssignment,
    isExpressionStatement: ast.isExpressionStatement,
    isFunctionDeclaration: ast.isFunctionDeclaration,
    isFunctionExpression: ast.isFunctionExpression,
    isIdentifier: ast.isIdentifier,
    isImportSpecifier: ast.isImportSpecifier,
    isObjectBindingPattern: ast.isObjectBindingPattern,
    isPropertyAccessExpression: ast.isPropertyAccessExpression,
    isPropertyAssignment: ast.isPropertyAssignment,
    isPropertyDeclaration: ast.isPropertyDeclaration,
    isShorthandPropertyAssignment: ast.isShorthandPropertyAssignment,
    isSpreadAssignment: ast.isSpreadAssignment,
    isStringLiteral: ast.isStringLiteral,
    isVariableDeclaration: ast.isVariableDeclaration,
    isVariableStatement: ast.isVariableStatement
  } as unknown) as TsApi;
}

/** Compiler options in the shape the native API expects. */
export type NativeCompilerOptions = Record<string, unknown>;

export function toNativeCompilerOptions(
  options: ts.CompilerOptions
): NativeCompilerOptions {
  const result: NativeCompilerOptions = {};
  Object.keys(options).forEach(key => {
    const value = options[key];
    if (value !== undefined) {
      result[key] = value;
    }
  });
  return result;
}

/**
 * The parts of a TypeScript 7 `Program` (from `typescript/sync`) that the parser uses.
 * Structural, so that the public typings do not depend on the TypeScript 7 package.
 */
export interface NativeProgram {
  getProject(): { readonly checker: unknown };
  getSourceFile(fileName: string): unknown;
  getCurrentDirectory(): string;
}

export function isNativeProgram(program: object): program is NativeProgram {
  return typeof (program as NativeProgram).getProject === 'function';
}

function toAbsolute(cwd: string, fileName: string): string {
  return path
    .resolve(cwd, fileName)
    .split(path.sep)
    .join('/');
}

/**
 * Wraps a native program for the parser. The program is not disposed of here: that is up
 * to whoever created it.
 *
 * Like the classic API, the files that are parsed are reported with the names they were
 * given as, other (imported) files with absolute paths.
 */
export function createNativeHost(
  program: NativeProgram,
  fileNames: readonly string[],
  cwd: string = program.getCurrentDirectory(),
  tsApi: TsApi = createNativeTsApi(loadNativeTypeScript())
): ParserHost {
  const givenNames = new Map<string, string>();
  fileNames.forEach(fileName => {
    givenNames.set(
      toAbsolute(cwd, fileName),
      fileName.split(path.sep).join('/')
    );
  });
  return {
    kind: 'native',
    ts: tsApi,
    checker: program.getProject().checker as TsChecker,
    getSourceFile: fileName =>
      program.getSourceFile(path.resolve(cwd, fileName)) as
        | ts.SourceFile
        | undefined,
    getFileName: source => givenNames.get(source.fileName) || source.fileName
  };
}

/**
 * A short-lived connection to a native tsc process.
 * Always `dispose()` it: the process stays alive until then.
 */
export class NativeSession {
  readonly native: NativeTypeScript;
  readonly tsApi: TsApi;
  private readonly api: NativeObject;
  private readonly cwd: string;
  private disposed = false;
  constructor(cwd: string = process.cwd()) {
    this.cwd = path.resolve(cwd);
    this.native = loadNativeTypeScript();
    this.tsApi = createNativeTsApi(this.native);
    this.api = new this.native.sync.API({ cwd: this.cwd });
  }

  createProgram(
    fileNames: readonly string[],
    options: NativeCompilerOptions
  ): ParserHost {
    const rootFiles = fileNames.map(fileName => toAbsolute(this.cwd, fileName));
    const program = this.api.createProgram(rootFiles, options);
    return createNativeHost(program, fileNames, this.cwd, this.tsApi);
  }

  /** Reads a tsconfig file into native compiler options. */
  parseConfigFile(
    tsconfigPath: string
  ): { options: NativeCompilerOptions; errors: readonly any[] } {
    const parsed = this.api.parseConfigFile(path.resolve(tsconfigPath));
    return { options: parsed.options || {}, errors: parsed.errors || [] };
  }

  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      this.api.close();
    }
  }
}
