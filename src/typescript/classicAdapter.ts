// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

import {
  ParserHost,
  TsChecker,
  TsJsDocTag,
  TsNodeHandle,
  TsSignature,
  TsSymbol,
  TsType
} from './api';
import { normalizeTypeString } from './normalizeTypeString';

type TypeScript = typeof ts;

/*
 * Adapts the classic (TypeScript <= 6) compiler API to the TypeScript 7 object model the
 * parser is written against (see `api.ts`).
 *
 * This file is meant to be thrown away once the classic API is no longer supported.
 */

/**
 * Declaration of a property assignment on a function (`Component.Item = Item`):
 * the classic API reports its left-hand side, the TypeScript 7 API the whole assignment.
 */
function toNativeDeclaration(
  t: TypeScript,
  node: ts.Declaration
): ts.Declaration {
  const parent = node.parent;
  if (
    (t.isPropertyAccessExpression(node) || t.isElementAccessExpression(node)) &&
    parent &&
    t.isBinaryExpression(parent) &&
    parent.left === node
  ) {
    return (parent as unknown) as ts.Declaration;
  }
  return node;
}

class ClassicContext {
  private readonly symbols = new WeakMap<ts.Symbol, ClassicSymbol>();
  private readonly types = new WeakMap<ts.Type, ClassicType>();
  private readonly signatures = new WeakMap<ts.Signature, ClassicSignature>();
  private nextId = 1;

  constructor(readonly ts: TypeScript, readonly checker: ts.TypeChecker) {}

  newId() {
    return this.nextId++;
  }

  symbol(symbol: ts.Symbol | undefined): TsSymbol | undefined {
    if (!symbol) {
      return undefined;
    }
    let adapted = this.symbols.get(symbol);
    if (!adapted) {
      adapted = new ClassicSymbol(this, symbol);
      this.symbols.set(symbol, adapted);
    }
    return adapted;
  }

  symbolList(symbols: readonly ts.Symbol[] | undefined): TsSymbol[] {
    return (symbols || []).map(symbol => this.symbol(symbol)!);
  }

  symbolTable(table: ts.SymbolTable | undefined): Map<string, TsSymbol> {
    const result = new Map<string, TsSymbol>();
    if (table) {
      table.forEach((symbol, name) => {
        result.set(name as string, this.symbol(symbol)!);
      });
    }
    return result;
  }

  type(type: ts.Type | undefined): TsType | undefined {
    if (!type) {
      return undefined;
    }
    let adapted = this.types.get(type);
    if (!adapted) {
      adapted = new ClassicType(this, type);
      this.types.set(type, adapted);
    }
    return adapted;
  }

  signature(signature: ts.Signature): TsSignature {
    let adapted = this.signatures.get(signature);
    if (!adapted) {
      adapted = new ClassicSignature(this, signature);
      this.signatures.set(signature, adapted);
    }
    return adapted;
  }
}

function unwrapSymbol(symbol: TsSymbol): ts.Symbol {
  return (symbol as ClassicSymbol).raw;
}

function unwrapType(type: TsType): ts.Type {
  return (type as ClassicType).raw;
}

class ClassicSymbol implements TsSymbol {
  readonly id: number;
  private declarationsCache: TsNodeHandle[] | undefined;

  constructor(private readonly ctx: ClassicContext, readonly raw: ts.Symbol) {
    this.id = ctx.newId();
  }

  get name() {
    return this.raw.getName();
  }

  get escapedName() {
    return this.raw.escapedName as string;
  }

  get flags() {
    return this.raw.flags;
  }

  private handle(declaration: ts.Declaration): TsNodeHandle {
    const node = toNativeDeclaration(this.ctx.ts, declaration);
    return { kind: node.kind, resolve: () => node };
  }

  get declarations(): readonly TsNodeHandle[] {
    if (!this.declarationsCache) {
      this.declarationsCache = (this.raw.declarations || []).map(declaration =>
        this.handle(declaration)
      );
    }
    return this.declarationsCache;
  }

  get valueDeclaration() {
    return this.raw.valueDeclaration
      ? this.handle(this.raw.valueDeclaration)
      : undefined;
  }

  getExports() {
    return this.ctx.symbolTable(this.raw.exports);
  }

  getMembers() {
    return this.ctx.symbolTable(this.raw.members);
  }

  getDocumentationComment() {
    // Symbols created by the checker (mapped types) may not have documentation support.
    return typeof this.raw.getDocumentationComment === 'function'
      ? this.ctx.ts.displayPartsToString(
          this.raw.getDocumentationComment(this.ctx.checker)
        )
      : '';
  }

  getJsDocTags(): readonly TsJsDocTag[] {
    const tags =
      typeof this.raw.getJsDocTags === 'function'
        ? this.raw.getJsDocTags()
        : [];
    return tags.map(tag => ({
      name: tag.name,
      text: this.ctx.ts.displayPartsToString(tag.text)
    }));
  }
}

class ClassicType implements TsType {
  constructor(private readonly ctx: ClassicContext, readonly raw: ts.Type) {}

  get flags() {
    return this.raw.flags;
  }

  get objectFlags() {
    return this.raw.flags & this.ctx.ts.TypeFlags.Object
      ? (this.raw as ts.ObjectType).objectFlags
      : undefined;
  }

  get value() {
    return (this.raw as ts.LiteralType).value;
  }

  getSymbol() {
    return this.ctx.symbol(this.raw.getSymbol());
  }

  getAliasSymbol() {
    return this.ctx.symbol(this.raw.aliasSymbol);
  }

  getProperties() {
    return this.ctx.symbolList(this.raw.getProperties());
  }

  getProperty(name: string) {
    return this.ctx.symbol(this.raw.getProperty(name));
  }

  getApparentProperties() {
    return this.ctx.symbolList(this.raw.getApparentProperties());
  }

  getCallSignatures() {
    return this.raw.getCallSignatures().map(s => this.ctx.signature(s));
  }

  getConstructSignatures() {
    return this.raw.getConstructSignatures().map(s => this.ctx.signature(s));
  }

  getTypes() {
    return (
      ((this.raw as ts.UnionOrIntersectionType).types as
        | ts.Type[]
        | undefined) || []
    ).map(type => this.ctx.type(type)!);
  }

  isUnionType() {
    return this.raw.isUnion();
  }

  isIntersectionType() {
    return this.raw.isIntersection();
  }

  isStringLiteralType() {
    return this.raw.isStringLiteral();
  }

  isNumberLiteralType() {
    return this.raw.isNumberLiteral();
  }
}

class ClassicSignature implements TsSignature {
  constructor(
    private readonly ctx: ClassicContext,
    private readonly raw: ts.Signature
  ) {}

  getParameters() {
    return this.ctx.symbolList(this.raw.getParameters());
  }

  getReturnType() {
    return this.ctx.type(this.raw.getReturnType())!;
  }
}

class ClassicChecker implements TsChecker {
  constructor(private readonly ctx: ClassicContext) {}

  private get checker() {
    return this.ctx.checker;
  }

  getSymbolAtLocation(node: ts.Node) {
    return this.ctx.symbol(this.checker.getSymbolAtLocation(node));
  }

  getShorthandAssignmentValueSymbol(node: ts.Node) {
    return this.ctx.symbol(
      this.checker.getShorthandAssignmentValueSymbol(node)
    );
  }

  getTypeOfSymbolAtLocation(symbol: TsSymbol, node: ts.Node) {
    return this.ctx.type(
      this.checker.getTypeOfSymbolAtLocation(unwrapSymbol(symbol), node)
    )!;
  }

  getTypeOfSymbol(symbol: TsSymbol) {
    // `getTypeOfSymbol` is only public in recent versions; the location is optional at runtime.
    return this.ctx.type(
      this.checker.getTypeOfSymbolAtLocation(
        unwrapSymbol(symbol),
        (undefined as unknown) as ts.Node
      )
    )!;
  }

  getAliasedSymbol(symbol: TsSymbol) {
    return this.ctx.symbol(
      this.checker.getAliasedSymbol(unwrapSymbol(symbol))
    )!;
  }

  getExportsOfModule(symbol: TsSymbol) {
    return this.ctx.symbolList(
      this.checker.getExportsOfModule(unwrapSymbol(symbol))
    );
  }

  getRootSymbols(symbol: TsSymbol) {
    return this.ctx.symbolList(
      this.checker.getRootSymbols(unwrapSymbol(symbol))
    );
  }

  getBaseConstraintOfType(type: TsType) {
    return this.ctx.type(
      this.checker.getBaseConstraintOfType(unwrapType(type))
    );
  }

  symbolToParameterDeclaration(
    symbol: TsSymbol,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ) {
    return this.checker.symbolToParameterDeclaration(
      unwrapSymbol(symbol),
      enclosingDeclaration,
      flags
    );
  }

  /**
   * Prints a type. TypeScript 7 prints union members in a different order than earlier
   * versions, so the output is normalized to the TypeScript 7 order.
   */
  typeToString(
    type: TsType,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ): string {
    return normalizeTypeString(
      this.checker.typeToString(unwrapType(type), enclosingDeclaration, flags)
    );
  }
}

export function createClassicHost(
  t: TypeScript,
  program: ts.Program
): ParserHost {
  const ctx = new ClassicContext(t, program.getTypeChecker());
  return {
    kind: 'classic',
    ts: t,
    checker: new ClassicChecker(ctx),
    getSourceFile: fileName => program.getSourceFile(fileName),
    getFileName: source => source.fileName
  };
}
