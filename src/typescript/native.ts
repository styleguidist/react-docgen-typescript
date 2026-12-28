import * as path from 'path';
// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

import { ParserHost, TsApi, TsChecker } from './api';
import { loadNativeTypeScript, NativeTypeScript } from './loadNative';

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
 * A short-lived connection to a native tsc process.
 * Always `dispose()` it: the process stays alive until then.
 */
export class NativeSession {
  readonly native: NativeTypeScript;
  readonly tsApi: TsApi;
  private readonly api: NativeObject;
  private readonly cwd: string;
  private disposed = false;
  /**
   * Maps the absolute paths of root files to the names they were given as. Like the classic
   * API, root files are reported as given, other (imported) files with absolute paths.
   */
  private readonly rootFileNames = new Map<string, string>();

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
    const rootFiles = fileNames.map(fileName => {
      const absolute = path
        .resolve(this.cwd, fileName)
        .split(path.sep)
        .join('/');
      this.rootFileNames.set(absolute, fileName.split(path.sep).join('/'));
      return absolute;
    });
    const program = this.api.createProgram(rootFiles, options);
    const checker: TsChecker = program.getProject().checker;
    return {
      kind: 'native',
      ts: this.tsApi,
      checker,
      getSourceFile: (fileName: string): ts.SourceFile | undefined =>
        program.getSourceFile(path.resolve(this.cwd, fileName)),
      getFileName: (source: ts.SourceFile) =>
        this.rootFileNames.get(source.fileName) || source.fileName
    };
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
