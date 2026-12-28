// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

import {
  TsApi,
  TsChecker,
  TsJsDocTag,
  TsNodeHandle,
  TsSignature,
  TsSymbol,
  TsType
} from './api';
import { normalizeTypeString } from './normalizeTypeString';

/*
 * Helpers that fill the gaps of the TypeScript 7 API where the parser relied on compiler
 * internals of the classic implementation. They only use the public object model from
 * `api.ts`, so they work with both implementations.
 */

let nextSyntheticId = -1;

function handleFor(node: ts.Declaration): TsNodeHandle {
  return { kind: node.kind, resolve: () => node };
}

function declarationKey(node: ts.Node): string {
  return `${node.getSourceFile().fileName}:${node.pos}:${node.end}:${
    node.kind
  }`;
}

/**
 * A property that exists on several members of a union, standing in for the synthetic
 * union property the classic checker creates: its declarations, documentation and type
 * combine those of every member.
 */
export class SyntheticUnionSymbol implements TsSymbol {
  readonly id = nextSyntheticId--;

  constructor(
    private readonly ts: TsApi,
    readonly constituents: readonly TsSymbol[]
  ) {}

  get name() {
    return this.constituents[0].name;
  }

  get escapedName() {
    return this.constituents[0].escapedName;
  }

  get flags(): ts.SymbolFlags {
    const { Optional } = this.ts.SymbolFlags;
    const optional = this.constituents.some(
      symbol => (symbol.flags & Optional) !== 0
    );
    return (this.constituents[0].flags & ~Optional) | (optional ? Optional : 0);
  }

  get declarations(): readonly TsNodeHandle[] {
    const seen = new Set<string>();
    const handles: TsNodeHandle[] = [];
    for (const symbol of this.constituents) {
      for (const handle of symbol.declarations) {
        const node = handle.resolve();
        if (node && !seen.has(declarationKey(node))) {
          seen.add(declarationKey(node));
          handles.push(handleFor(node));
        }
      }
    }
    return handles;
  }

  get valueDeclaration() {
    return this.constituents[0].valueDeclaration;
  }

  getExports() {
    return new Map<string, TsSymbol>();
  }

  getMembers() {
    return new Map<string, TsSymbol>();
  }

  getDocumentationComment(checker: TsChecker): string {
    const comments: string[] = [];
    for (const symbol of this.constituents) {
      const comment = symbol.getDocumentationComment(checker);
      if (comment && comments.indexOf(comment) === -1) {
        comments.push(comment);
      }
    }
    return comments.join('\n');
  }

  getJsDocTags(checker: TsChecker): readonly TsJsDocTag[] {
    const tags: TsJsDocTag[] = [];
    for (const symbol of this.constituents) {
      tags.push(...symbol.getJsDocTags(checker));
    }
    return tags;
  }
}

/** The type of a {@link SyntheticUnionSymbol}: the union of its constituents' types. */
export class SyntheticUnionType implements TsType {
  constructor(
    private readonly ts: TsApi,
    private readonly members: readonly TsType[]
  ) {}

  get flags(): ts.TypeFlags {
    return this.ts.TypeFlags.Union;
  }

  getSymbol() {
    return undefined;
  }

  getAliasSymbol() {
    return undefined;
  }

  getProperties(): readonly TsSymbol[] {
    return [];
  }

  getProperty() {
    return undefined;
  }

  getApparentProperties(): readonly TsSymbol[] {
    return [];
  }

  getCallSignatures(): readonly TsSignature[] {
    return [];
  }

  getConstructSignatures(): readonly TsSignature[] {
    return [];
  }

  getTypes() {
    return this.members;
  }

  isUnionType() {
    return true;
  }

  isIntersectionType() {
    return false;
  }

  isStringLiteralType() {
    return false;
  }

  isNumberLiteralType() {
    return false;
  }
}

/**
 * Wraps a checker so it understands the synthetic symbols and types above.
 */
export class SyntheticAwareChecker implements TsChecker {
  constructor(private readonly ts: TsApi, private readonly inner: TsChecker) {}

  getSymbolAtLocation(node: ts.Node) {
    return this.inner.getSymbolAtLocation(node);
  }

  getShorthandAssignmentValueSymbol(node: ts.Node) {
    return this.inner.getShorthandAssignmentValueSymbol(node);
  }

  getAliasedSymbol(symbol: TsSymbol) {
    return this.inner.getAliasedSymbol(symbol);
  }

  getExportsOfModule(symbol: TsSymbol) {
    return this.inner.getExportsOfModule(symbol);
  }

  getBaseConstraintOfType(type: TsType) {
    return type instanceof SyntheticUnionType
      ? undefined
      : this.inner.getBaseConstraintOfType(type);
  }

  symbolToParameterDeclaration(
    symbol: TsSymbol,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ) {
    return this.inner.symbolToParameterDeclaration(
      symbol,
      enclosingDeclaration,
      flags
    );
  }

  getRootSymbols(symbol: TsSymbol): readonly TsSymbol[] {
    return symbol instanceof SyntheticUnionSymbol
      ? symbol.constituents
      : this.inner.getRootSymbols(symbol);
  }

  getTypeOfSymbol(symbol: TsSymbol): TsType {
    return this.getTypeOfSymbolAtLocation(symbol, undefined);
  }

  /** Unlike the native API, the location is optional. */
  getTypeOfSymbolAtLocation(
    symbol: TsSymbol,
    node: ts.Node | undefined
  ): TsType {
    if (!(symbol instanceof SyntheticUnionSymbol)) {
      return node
        ? this.inner.getTypeOfSymbolAtLocation(symbol, node)
        : this.inner.getTypeOfSymbol(symbol);
    }

    const members: TsType[] = [];
    const addMember = (type: TsType) => {
      if (type.flags & this.ts.TypeFlags.Union) {
        type.getTypes().forEach(addMember);
      } else if (
        !(type.flags & this.ts.TypeFlags.Never) &&
        members.indexOf(type) === -1
      ) {
        members.push(type);
      }
    };
    for (const constituent of symbol.constituents) {
      addMember(this.getTypeOfSymbolAtLocation(constituent, node));
    }
    return members.length === 1
      ? members[0]
      : new SyntheticUnionType(this.ts, members);
  }

  typeToString(
    type: TsType,
    enclosingDeclaration?: ts.Node,
    flags?: number
  ): string {
    if (!(type instanceof SyntheticUnionType)) {
      return this.inner.typeToString(type, enclosingDeclaration, flags);
    }

    const members: string[] = [];
    for (const member of type.getTypes()) {
      const text = this.typeToString(member, enclosingDeclaration, flags);
      if (members.indexOf(text) === -1) {
        members.push(text);
      }
    }
    return normalizeTypeString(members.join(' | '));
  }
}

/**
 * Returns every property that exists on any member of the given types.
 *
 * Mirrors the classic checker's internal `getAllPossiblePropertiesOfTypes`. When the
 * containing union/intersection is known, properties are read from it so that properties
 * shared by several members get their combined symbol.
 */
export function getAllPossibleProperties(
  t: TsApi,
  types: readonly TsType[],
  containingType?: TsType
): TsSymbol[] {
  const byName = new Map<string, TsSymbol[]>();
  for (const type of types) {
    for (const property of type.getApparentProperties()) {
      const symbols = byName.get(property.name);
      if (!symbols) {
        byName.set(property.name, [property]);
      } else if (!symbols.some(symbol => symbol.id === property.id)) {
        symbols.push(property);
      }
    }
  }

  const result: TsSymbol[] = [];
  byName.forEach((symbols, name) => {
    const combined =
      containingType && symbols.length > 1
        ? containingType.getProperty(name)
        : undefined;
    if (combined) {
      result.push(combined);
    } else if (symbols.length === 1) {
      result.push(symbols[0]);
    } else {
      result.push(new SyntheticUnionSymbol(t, symbols));
    }
  });
  return result;
}

/**
 * The exports of a symbol.
 *
 * The classic binder records property assignments on functions
 * (`Component.displayName = '...'`, `Component.Item = Item`) as exports of the function's
 * symbol. The native API only exposes them as properties of the function's type, so those
 * are added here.
 */
export function getSymbolExports(
  t: TsApi,
  checker: TsChecker,
  symbol: TsSymbol
): Map<string, TsSymbol> {
  const result = new Map<string, TsSymbol>();
  try {
    symbol.getExports().forEach((exported, name) => result.set(name, exported));
  } catch {
    // Some symbols cannot have exports (the native API throws for them).
  }

  const declaration =
    symbol.valueDeclaration && symbol.valueDeclaration.resolve();
  if (!declaration) {
    return result;
  }
  const initializer = t.isVariableDeclaration(declaration)
    ? declaration.initializer
    : undefined;
  const isFunctionSymbol =
    t.isFunctionDeclaration(declaration) ||
    (!!initializer &&
      (t.isArrowFunction(initializer) || t.isFunctionExpression(initializer)));
  if (!isFunctionSymbol) {
    return result;
  }

  const { SyntaxKind } = t;
  const expandoKinds = [
    SyntaxKind.PropertyAccessExpression,
    SyntaxKind.ElementAccessExpression,
    SyntaxKind.BinaryExpression
  ];
  checker
    .getTypeOfSymbolAtLocation(symbol, declaration)
    .getProperties()
    .filter(property =>
      property.declarations.some(
        propertyDeclaration =>
          expandoKinds.indexOf(propertyDeclaration.kind) !== -1
      )
    )
    .forEach(property => {
      if (!result.has(property.escapedName)) {
        result.set(property.escapedName, property);
      }
    });

  return result;
}
