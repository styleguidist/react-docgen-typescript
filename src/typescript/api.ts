// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

/**
 * Which TypeScript implementation the parser runs against.
 *
 * - `classic`: the JavaScript implementation from the `typescript` package (6.x).
 * - `native`: the TypeScript 7.1+ native (Go) implementation, loaded from the
 *   `@typescript/native` alias or from `typescript` when it resolves to 7.1+.
 */
export type TypeScriptImplementation = 'classic' | 'native';

/*
 * The parser is written against the object model of the TypeScript 7 API
 * (`typescript/sync`). The interfaces below describe the subset it uses.
 *
 *   - The native implementation hands its own objects to the parser.
 *   - The classic implementation is adapted to this model (see `classicAdapter.ts`).
 *     That adapter is meant to be thrown away once TypeScript 6 is no longer supported.
 *
 * AST nodes are shared by both models, so they keep using the `ts` node types.
 */

/** A reference to a declaration node, resolved on demand. */
export interface TsNodeHandle<T extends ts.Node = ts.Declaration> {
  readonly kind: ts.SyntaxKind;
  resolve(): T | undefined;
}

export interface TsJsDocTag {
  readonly name: string;
  readonly text?: string;
}

export interface TsSymbol {
  /** Symbols are not identity-stable in the native API: compare them by `id`. */
  readonly id: number;
  readonly name: string;
  readonly escapedName: string;
  readonly flags: ts.SymbolFlags;
  readonly declarations: readonly TsNodeHandle[];
  readonly valueDeclaration: TsNodeHandle | undefined;
  getExports(): ReadonlyMap<string, TsSymbol>;
  getMembers(): ReadonlyMap<string, TsSymbol>;
  getDocumentationComment(checker: TsChecker): string;
  getJsDocTags(checker: TsChecker): readonly TsJsDocTag[];
}

export interface TsType {
  readonly flags: ts.TypeFlags;
  /** Only present on object types. */
  readonly objectFlags?: ts.ObjectFlags;
  /** The value of literal types. */
  readonly value?: string | number | boolean | object;
  getSymbol(): TsSymbol | undefined;
  getAliasSymbol(): TsSymbol | undefined;
  getProperties(): readonly TsSymbol[];
  getProperty(name: string): TsSymbol | undefined;
  getApparentProperties(): readonly TsSymbol[];
  getCallSignatures(): readonly TsSignature[];
  getConstructSignatures(): readonly TsSignature[];
  /** The members of a union or intersection. */
  getTypes(): readonly TsType[];
  isUnionType(): boolean;
  isIntersectionType(): boolean;
  isStringLiteralType(): boolean;
  isNumberLiteralType(): boolean;
}

export interface TsSignature {
  getParameters(): readonly TsSymbol[];
  getReturnType(): TsType;
}

export interface TsChecker {
  getSymbolAtLocation(node: ts.Node): TsSymbol | undefined;
  getShorthandAssignmentValueSymbol(node: ts.Node): TsSymbol | undefined;
  getTypeOfSymbolAtLocation(symbol: TsSymbol, node: ts.Node): TsType;
  getTypeOfSymbol(symbol: TsSymbol): TsType;
  getAliasedSymbol(symbol: TsSymbol): TsSymbol;
  getExportsOfModule(symbol: TsSymbol): readonly TsSymbol[];
  getRootSymbols(symbol: TsSymbol): readonly TsSymbol[];
  getBaseConstraintOfType(type: TsType): TsType | undefined;
  symbolToParameterDeclaration(
    symbol: TsSymbol,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ): ts.ParameterDeclaration | undefined;
  typeToString(
    type: TsType,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ): string;
}

/**
 * The value-level parts of the `typescript` / `typescript/ast` modules the parser relies on.
 * Both implementations provide these, so the parser never touches `typescript` directly.
 */
export type TsApi = Pick<
  typeof ts,
  | 'SyntaxKind'
  | 'SymbolFlags'
  | 'TypeFlags'
  | 'ObjectFlags'
  | 'ModifierFlags'
  | 'getCombinedModifierFlags'
  | 'getNameOfDeclaration'
  | 'isArrowFunction'
  | 'isBindingElement'
  | 'isCallExpression'
  | 'isClassDeclaration'
  | 'isExportAssignment'
  | 'isExpressionStatement'
  | 'isFunctionDeclaration'
  | 'isFunctionExpression'
  | 'isIdentifier'
  | 'isImportSpecifier'
  | 'isObjectBindingPattern'
  | 'isPropertyAccessExpression'
  | 'isPropertyAssignment'
  | 'isPropertyDeclaration'
  | 'isShorthandPropertyAssignment'
  | 'isSpreadAssignment'
  | 'isStringLiteral'
  | 'isVariableDeclaration'
  | 'isVariableStatement'
>;

/** Everything the parser needs from a TypeScript program. */
export interface ParserHost {
  readonly kind: TypeScriptImplementation;
  readonly ts: TsApi;
  readonly checker: TsChecker;
  getSourceFile(fileName: string): ts.SourceFile | undefined;
  /**
   * The file name to report for a source file. The classic implementation keeps file names
   * relative when the input files were given as relative paths; the native one always
   * reports absolute paths.
   */
  getFileName(source: ts.SourceFile): string;
}
