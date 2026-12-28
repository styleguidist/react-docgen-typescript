import * as fs from 'fs';
import * as path from 'path';
// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';

import { buildFilter } from './buildFilter';
import { trimFileName } from './trimFileName';
import {
  ParserHost,
  TsApi,
  TsJsDocTag,
  TsSignature,
  TsSymbol,
  TsType,
  TypeScriptImplementation
} from './typescript/api';
import { getClassicHost, getClassicTypeScript } from './typescript/classic';
import { NativeSession, toNativeCompilerOptions } from './typescript/native';
import { sortByUnionOrder } from './typescript/normalizeTypeString';
import {
  getAllPossibleProperties,
  getSymbolExports,
  SyntheticAwareChecker
} from './typescript/syntheticProperties';

export { TypeScriptImplementation, TsSymbol, TsType, TsSignature };

type InterfaceOrTypeAliasDeclaration =
  | ts.TypeAliasDeclaration
  | ts.InterfaceDeclaration;
export interface StringIndexedObject<T> {
  [key: string]: T;
}

export interface ComponentDoc {
  expression?: TsSymbol;
  rootExpression?: TsSymbol;
  displayName: string;
  filePath: string;
  description: string;
  props: Props;
  methods: Method[];
  tags?: StringIndexedObject<string>;
}

export interface Props extends StringIndexedObject<PropItem> {}

export interface PropItem {
  name: string;
  required: boolean;
  type: PropItemType;
  description: string;
  defaultValue: any;
  parent?: ParentType;
  declarations?: ParentType[];
  tags?: {};
}

export interface Method {
  name: string;
  docblock: string;
  modifiers: string[];
  params: MethodParameter[];
  returns?: {
    description?: string | null;
    type?: string;
  } | null;
  description: string;
}

export interface MethodParameter {
  name: string;
  description?: string | null;
  type: MethodParameterType;
}

export interface MethodParameterType {
  name: string;
}

export interface Component {
  name: string;
}

export interface PropItemType {
  name: string;
  value?: any;
  raw?: string;
}

export interface ParentType {
  name: string;
  fileName: string;
}

export type PropFilter = (props: PropItem, component: Component) => boolean;

export type ComponentNameResolver = (
  exp: TsSymbol,
  source: ts.SourceFile
) => string | undefined | null | false;

export interface ParserOptions {
  propFilter?: StaticPropFilter | PropFilter;
  componentNameResolver?: ComponentNameResolver;
  shouldExtractLiteralValuesFromEnum?: boolean;
  shouldRemoveUndefinedFromOptional?: boolean;
  shouldExtractValuesFromUnion?: boolean;
  shouldSortUnions?: boolean;
  skipChildrenPropWithoutDoc?: boolean;
  savePropValueAsString?: boolean;
  shouldIncludePropTagMap?: boolean;
  shouldIncludeExpression?: boolean;
  customComponentTypes?: string[];
  /**
   * Which TypeScript implementation to use.
   * - `'classic'` (default): the `typescript` package (6.x).
   * - `'native'`: TypeScript 7.1+, loaded from the `@typescript/native` alias or,
   *   failing that, from `typescript` when it is 7.1+. Requires Node.js 20.19+ / 22.12+.
   */
  typescript?: TypeScriptImplementation;
}

export interface StaticPropFilter {
  skipPropsWithName?: string[] | string;
  skipPropsWithoutDoc?: boolean;
}

export const defaultParserOpts: ParserOptions = {};

export interface FileParser {
  parse(filePathOrPaths: string | string[]): ComponentDoc[];
  parseWithProgramProvider(
    filePathOrPaths: string | string[],
    programProvider?: () => ts.Program
  ): ComponentDoc[];
}

// Enum values are inlined (instead of using `ts.JsxEmit` etc.) so that loading this module
// does not require the classic `typescript` package. They are identical across versions.
export const defaultOptions: ts.CompilerOptions = {
  jsx: 2 as ts.JsxEmit.React,
  module: 1 as ts.ModuleKind.CommonJS,
  target: 99 as ts.ScriptTarget.Latest,
  esModuleInterop: true,
  // TypeScript 6+ enables `strict` by default; keep the historical output stable.
  strict: false
};

/**
 * Option sets created by this library (rather than passed in by the user).
 * They get version-specific adjustments when the program is created.
 */
const libraryDefaultOptions = new WeakSet<ts.CompilerOptions>([defaultOptions]);

function isTypeScriptImplementation(
  value: unknown
): value is TypeScriptImplementation {
  return value === 'classic' || value === 'native';
}

function getImplementation(
  parserOpts: ParserOptions
): TypeScriptImplementation {
  const implementation = parserOpts.typescript || 'classic';
  if (!isTypeScriptImplementation(implementation)) {
    throw new Error(
      `react-docgen-typescript: unknown \`typescript\` option "${implementation}", expected "classic" or "native".`
    );
  }
  return implementation;
}

function withDefaultTypes(options: ts.CompilerOptions): ts.CompilerOptions {
  if (libraryDefaultOptions.has(options) && options.types === undefined) {
    return { ...options, types: ['*'] };
  }
  return options;
}

/**
 * Parses a file with default TS options
 * @param filePathOrPaths component file that should be parsed
 * @param parserOpts options used to parse the files
 */
export function parse(
  filePathOrPaths: string | string[],
  parserOpts: ParserOptions = defaultParserOpts
) {
  return withCompilerOptions(defaultOptions, parserOpts).parse(filePathOrPaths);
}

/**
 * Constructs a parser for a default configuration.
 */
export function withDefaultConfig(
  parserOpts: ParserOptions = defaultParserOpts
): FileParser {
  return withCompilerOptions(defaultOptions, parserOpts);
}

/**
 * Constructs a parser for a specified tsconfig file.
 */
export function withCustomConfig(
  tsconfigPath: string,
  parserOpts: ParserOptions
): FileParser {
  if (getImplementation(parserOpts || defaultParserOpts) === 'native') {
    return withCompilerOptions(
      readNativeConfig(tsconfigPath) as ts.CompilerOptions,
      parserOpts
    );
  }

  const ts = getClassicTypeScript();
  const basePath = path.dirname(tsconfigPath);
  const { config, error } = ts.readConfigFile(tsconfigPath, filename =>
    fs.readFileSync(filename, 'utf8')
  );

  if (error !== undefined) {
    // tslint:disable-next-line: max-line-length
    const errorText = `Cannot load custom tsconfig.json from provided path: ${tsconfigPath}, with error code: ${error.code}, message: ${error.messageText}`;
    throw new Error(errorText);
  }

  const { options, errors } = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    basePath,
    {},
    tsconfigPath
  );

  if (errors && errors.length) {
    if (errors[0] instanceof Error) throw errors[0];
    else if (errors[0].messageText)
      throw new Error(`TS${errors[0].code}: ${errors[0].messageText}`);
    else throw new Error(JSON.stringify(errors[0]));
  }

  return withCompilerOptions(options, parserOpts);
}

function formatNativeDiagnostic(diagnostic: any): string {
  if (diagnostic instanceof Error) {
    return diagnostic.message;
  }
  const message =
    typeof diagnostic.messageText === 'string'
      ? diagnostic.messageText
      : diagnostic.messageText && diagnostic.messageText.messageText
      ? diagnostic.messageText.messageText
      : diagnostic.text || diagnostic.message;
  return message
    ? `TS${diagnostic.code}: ${message}`
    : JSON.stringify(diagnostic);
}

function readNativeConfig(tsconfigPath: string) {
  if (!fs.existsSync(tsconfigPath)) {
    throw new Error(
      `Cannot load custom tsconfig.json from provided path: ${tsconfigPath}, with error code: 5083, message: Cannot read file '${tsconfigPath}'.`
    );
  }
  const session = new NativeSession(path.dirname(path.resolve(tsconfigPath)));
  try {
    const { options, errors } = session.parseConfigFile(tsconfigPath);
    if (errors.length) {
      throw new Error(formatNativeDiagnostic(errors[0]));
    }
    return options;
  } finally {
    session.dispose();
  }
}

/**
 * Constructs a parser for a specified set of TS compiler options.
 */
export function withCompilerOptions(
  compilerOptions: ts.CompilerOptions,
  parserOpts: ParserOptions = defaultParserOpts
): FileParser {
  return {
    parse(filePathOrPaths: string | string[]): ComponentDoc[] {
      return parseWithProgramProvider(
        filePathOrPaths,
        compilerOptions,
        parserOpts
      );
    },
    parseWithProgramProvider(filePathOrPaths, programProvider) {
      return parseWithProgramProvider(
        filePathOrPaths,
        compilerOptions,
        parserOpts,
        programProvider
      );
    }
  };
}

const isOptional = (t: TsApi, prop: TsSymbol) =>
  // tslint:disable-next-line:no-bitwise
  (prop.flags & t.SymbolFlags.Optional) !== 0;

/** The declaration of a symbol: its value declaration, or else its first declaration. */
function resolveDeclaration(symbol: TsSymbol): ts.Declaration | undefined {
  const handle = symbol.valueDeclaration || symbol.declarations[0];
  return handle && handle.resolve();
}

function resolveValueDeclaration(symbol: TsSymbol): ts.Declaration | undefined {
  return symbol.valueDeclaration && symbol.valueDeclaration.resolve();
}

function resolveDeclarations(symbol: TsSymbol): ts.Declaration[] {
  return symbol.declarations
    .map(handle => handle.resolve())
    .filter((declaration): declaration is ts.Declaration => !!declaration);
}

function getTypeSymbolOf(type: TsType): TsSymbol | undefined {
  return type.getSymbol() || type.getAliasSymbol();
}

function sameSymbol(a: TsSymbol | undefined, b: TsSymbol | undefined) {
  return !!a && !!b && a.id === b.id;
}

/**
 * Whether a declaration is a property assignment on a function (`Component.Item = Item`),
 * which TypeScript 7 reports as the whole assignment.
 */
function isExpandoAssignment(t: TsApi, node: ts.Node): boolean {
  return (
    node.kind === t.SyntaxKind.BinaryExpression &&
    t.isPropertyAccessExpression((node as ts.BinaryExpression).left)
  );
}

interface JSDoc {
  description: string;
  fullComment: string;
  tags: StringIndexedObject<string>;
}

const defaultJSDoc: JSDoc = {
  description: '',
  fullComment: '',
  tags: {}
};

export class Parser {
  private readonly ts: TsApi;
  private readonly host: ParserHost;
  private readonly checker: SyntheticAwareChecker;
  private readonly propFilter: PropFilter;
  private readonly shouldRemoveUndefinedFromOptional: boolean;
  private readonly shouldExtractLiteralValuesFromEnum: boolean;
  private readonly shouldExtractValuesFromUnion: boolean;
  private readonly shouldSortUnions: boolean;
  private readonly savePropValueAsString: boolean;
  private readonly shouldIncludePropTagMap: boolean;
  private readonly shouldIncludeExpression: boolean;
  private propertiesOfPropsCache: Map<string, PropItem> = new Map();
  private componentsInfoCache: Map<string, ComponentDoc | null> = new Map();

  /**
   * @param program a classic `ts.Program`. (A `ParserHost`, as created for the
   * `typescript: 'native'` option, is accepted for internal use.)
   */
  constructor(program: ts.Program | ParserHost, opts: ParserOptions) {
    this.host =
      typeof (program as ts.Program).getTypeChecker === 'function'
        ? getClassicHost(program as ts.Program)
        : (program as ParserHost);
    this.ts = this.host.ts;
    const {
      savePropValueAsString,
      shouldExtractLiteralValuesFromEnum,
      shouldRemoveUndefinedFromOptional,
      shouldExtractValuesFromUnion,
      shouldSortUnions,
      shouldIncludePropTagMap,
      shouldIncludeExpression
    } = opts;
    this.checker = new SyntheticAwareChecker(this.ts, this.host.checker);
    this.propFilter = buildFilter(opts);
    this.shouldExtractLiteralValuesFromEnum = Boolean(
      shouldExtractLiteralValuesFromEnum
    );
    this.shouldRemoveUndefinedFromOptional = Boolean(
      shouldRemoveUndefinedFromOptional
    );
    this.shouldExtractValuesFromUnion = Boolean(shouldExtractValuesFromUnion);
    this.shouldSortUnions = Boolean(shouldSortUnions);
    this.savePropValueAsString = Boolean(savePropValueAsString);
    this.shouldIncludePropTagMap = Boolean(shouldIncludePropTagMap);
    this.shouldIncludeExpression = Boolean(shouldIncludeExpression);
  }

  private typeToString(type: TsType): string {
    return this.checker.typeToString(type);
  }

  public getTypeSymbol(exp: TsSymbol) {
    const declaration = resolveDeclaration(exp);
    const type = this.checker.getTypeOfSymbolAtLocation(exp, declaration);
    return getTypeSymbolOf(type);
  }

  public isPlainObjectType(exp: TsSymbol) {
    let targetSymbol = exp;
    if (exp.flags & this.ts.SymbolFlags.Alias) {
      targetSymbol = this.checker.getAliasedSymbol(exp);
    }
    const declaration = resolveValueDeclaration(targetSymbol);

    if (!declaration || this.ts.isClassDeclaration(declaration)) {
      return false;
    }

    const type = this.checker.getTypeOfSymbolAtLocation(
      targetSymbol,
      declaration
    );
    // Confirm it's an object type
    if (!(type.flags & this.ts.TypeFlags.Object)) {
      return false;
    }
    const isPlain = !!(
      (type.objectFlags || 0) &
      (this.ts.ObjectFlags.Anonymous | this.ts.ObjectFlags.ObjectLiteral)
    );
    return isPlain;
  }

  /**
   * Attempts to gather a symbol's exports.
   * Some symbol's like `default` exports are aliased, so we need to get the real symbol.
   * @param exp symbol
   */
  public getComponentExports(exp: TsSymbol) {
    let targetSymbol = exp;

    let exports = getSymbolExports(this.ts, this.checker, targetSymbol);
    if (exports.size) {
      return { symbol: targetSymbol, exports };
    }

    if (exp.flags & this.ts.SymbolFlags.Alias) {
      targetSymbol = this.checker.getAliasedSymbol(exp);
    }
    exports = getSymbolExports(this.ts, this.checker, targetSymbol);
    if (exports.size) {
      return { symbol: targetSymbol, exports };
    }
  }

  private getComponentFromExpression(exp: TsSymbol) {
    let declaration = resolveDeclaration(exp);
    // Lookup component if it's a property assignment
    if (declaration && this.ts.isPropertyAssignment(declaration)) {
      if (this.ts.isIdentifier(declaration.initializer)) {
        const newSymbol = this.checker.getSymbolAtLocation(
          declaration.initializer
        );
        if (newSymbol) {
          exp = newSymbol;
          declaration = resolveDeclaration(exp);
        }
      }
    }

    const type = this.checker.getTypeOfSymbolAtLocation(exp, declaration);
    const typeSymbol = getTypeSymbolOf(type);

    if (!typeSymbol) {
      return exp;
    }

    const symbolName = typeSymbol.name;
    const valueDeclaration = resolveValueDeclaration(exp);
    if (
      (symbolName === 'MemoExoticComponent' ||
        symbolName === 'ForwardRefExoticComponent') &&
      valueDeclaration &&
      this.ts.isExportAssignment(valueDeclaration) &&
      this.ts.isCallExpression(valueDeclaration.expression)
    ) {
      const component = this.checker.getSymbolAtLocation(
        valueDeclaration.expression.arguments[0]
      );

      if (component) {
        exp = component;
      }
    }

    return exp;
  }

  public getComponentInfo(
    exp: TsSymbol,
    source: ts.SourceFile,
    componentNameResolver: ComponentNameResolver = () => undefined,
    customComponentTypes: ParserOptions['customComponentTypes'] = []
  ): ComponentDoc | null {
    if (exp.declarations.length === 0) {
      return null;
    }

    let rootExp = this.getComponentFromExpression(exp);
    const declaration = resolveDeclaration(rootExp);
    const type = this.checker.getTypeOfSymbolAtLocation(rootExp, declaration);

    let commentSource = rootExp;
    const typeSymbol = getTypeSymbolOf(type);
    const originalName = rootExp.name;
    const filePath = this.host.getFileName(source);
    const cacheKey = `${filePath}_${originalName}`;

    if (this.componentsInfoCache.has(cacheKey)) {
      return this.componentsInfoCache.get(cacheKey) as ComponentDoc | null;
    }

    if (!rootExp.valueDeclaration) {
      if (!typeSymbol && (rootExp.flags & this.ts.SymbolFlags.Alias) !== 0) {
        commentSource = this.checker.getAliasedSymbol(commentSource);
      } else if (!typeSymbol) {
        this.componentsInfoCache.set(cacheKey, null);
        return null;
      } else {
        rootExp = typeSymbol;
        const expName = rootExp.name;

        const defaultComponentTypes = [
          '__function',
          'StatelessComponent',
          'Stateless',
          'StyledComponentClass',
          'StyledComponent',
          'IStyledComponent',
          'FunctionComponent',
          'ForwardRefExoticComponent',
          'MemoExoticComponent'
        ];

        const supportedComponentTypes = [
          ...defaultComponentTypes,
          ...customComponentTypes
        ];

        if (supportedComponentTypes.indexOf(expName) !== -1) {
          commentSource = this.checker.getAliasedSymbol(commentSource);
        } else {
          commentSource = rootExp;
        }
      }
    } else if (
      type.getSymbol() &&
      declaration &&
      (isExpandoAssignment(this.ts, declaration) ||
        this.ts.isPropertyAccessExpression(declaration) ||
        this.ts.isPropertyDeclaration(declaration))
    ) {
      commentSource = type.getSymbol()!;
    }

    // Skip over PropTypes that are exported
    if (
      typeSymbol &&
      (typeSymbol.escapedName === 'Requireable' ||
        typeSymbol.escapedName === 'Validator')
    ) {
      this.componentsInfoCache.set(cacheKey, null);
      return null;
    }

    const propsType =
      this.extractPropsFromTypeIfStatelessComponent(type) ||
      this.extractPropsFromTypeIfStatefulComponent(type);

    const nameSource = originalName === 'default' ? rootExp : commentSource;
    const resolvedComponentName = componentNameResolver(nameSource, source);
    const { description, tags } = this.findDocComment(commentSource);
    const displayName =
      resolvedComponentName ||
      tags.visibleName ||
      computeComponentName(this.host, nameSource, source, customComponentTypes);
    const methods = this.getMethodsInfo(type);

    let result: ComponentDoc | null = null;
    if (propsType) {
      const commentSourceDeclaration = resolveValueDeclaration(commentSource);
      if (!commentSourceDeclaration) {
        this.componentsInfoCache.set(cacheKey, null);
        return null;
      }
      const defaultProps = this.extractDefaultPropsFromComponent(
        commentSource,
        commentSourceDeclaration.getSourceFile()
      );
      const props = this.getPropsInfo(propsType, defaultProps);

      for (const propName of Object.keys(props)) {
        const prop = props[propName];
        const component: Component = { name: displayName };
        if (!this.propFilter(prop, component)) {
          delete props[propName];
        }
      }
      result = {
        tags,
        filePath,
        description,
        displayName,
        methods,
        props
      };
    } else if (description && displayName) {
      result = {
        tags,
        filePath,
        description,
        displayName,
        methods,
        props: {}
      };
    }

    if (result !== null && this.shouldIncludeExpression) {
      result.expression = rootExp;
      result.rootExpression = exp;
    }

    this.componentsInfoCache.set(cacheKey, result);
    return result;
  }

  public extractPropsFromTypeIfStatelessComponent(
    type: TsType
  ): TsSymbol | null {
    const callSignatures = type.getCallSignatures();

    if (callSignatures.length) {
      // Could be a stateless component.  Is a function, so the props object we're interested
      // in is the (only) parameter.

      for (const sig of callSignatures) {
        const params = sig.getParameters();
        if (params.length === 0) {
          continue;
        }
        // Maybe we could check return type instead,
        // but not sure if Element, ReactElement<T> are all possible values
        const propsParam = params[0];
        if (propsParam.name === 'props' || params.length === 1) {
          return propsParam;
        }
      }
    }

    return null;
  }

  public extractPropsFromTypeIfStatefulComponent(
    type: TsType
  ): TsSymbol | null {
    const constructSignatures = type.getConstructSignatures();

    if (constructSignatures.length) {
      // React.Component. Is a class, so the props object we're interested
      // in is the type of 'props' property of the object constructed by the class.

      for (const sig of constructSignatures) {
        const instanceType = sig.getReturnType();
        const props = instanceType.getProperty('props');

        if (props) {
          return props;
        }
      }
    }

    return null;
  }

  public extractMembersFromType(type: TsType): TsSymbol[] {
    const methodSymbols: TsSymbol[] = [];

    /**
     * Need to loop over properties first so we capture any
     * static methods. static methods aren't captured in type.symbol.members
     */
    type.getProperties().forEach(property => {
      // Only add members, don't add non-member properties
      if (this.getCallSignature(property)) {
        methodSymbols.push(property);
      }
    });

    const typeSymbol = type.getSymbol();
    if (typeSymbol) {
      typeSymbol.getMembers().forEach(member => {
        methodSymbols.push(member);
      });
    }

    return methodSymbols;
  }

  public getMethodsInfo(type: TsType): Method[] {
    const members = this.extractMembersFromType(type);
    const methods: Method[] = [];
    members.forEach(member => {
      if (!this.isTaggedPublic(member)) {
        return;
      }

      const name = member.name;
      const docblock = this.getFullJsDocComment(member).fullComment;
      const callSignature = this.getCallSignature(member);
      const params = this.getParameterInfo(callSignature);
      const description = member.getDocumentationComment(this.host.checker);
      const returnType = this.typeToString(callSignature.getReturnType());
      const returnDescription = this.getReturnDescription(member) || '';
      const modifiers = this.getModifiers(member);

      methods.push({
        description,
        docblock,
        modifiers,
        name,
        params,
        returns: returnDescription
          ? {
              description: returnDescription,
              type: returnType
            }
          : null
      });
    });

    return methods;
  }

  public getModifiers(member: TsSymbol) {
    const modifiers: string[] = [];
    const valueDeclaration = resolveValueDeclaration(member);
    if (!valueDeclaration) {
      return modifiers;
    }

    const flags = this.ts.getCombinedModifierFlags(valueDeclaration);
    const isStatic = (flags & this.ts.ModifierFlags.Static) !== 0; // tslint:disable-line no-bitwise

    if (isStatic) {
      modifiers.push('static');
    }

    return modifiers;
  }

  public getParameterInfo(callSignature: TsSignature): MethodParameter[] {
    return callSignature.getParameters().map(param => {
      const paramType = this.checker.getTypeOfSymbolAtLocation(
        param,
        resolveValueDeclaration(param)
      );
      const paramDeclaration = this.checker.symbolToParameterDeclaration(
        param,
        undefined,
        undefined
      );
      const isOptionalParam: boolean = !!(
        paramDeclaration && paramDeclaration.questionToken
      );

      return {
        description: param.getDocumentationComment(this.host.checker) || null,
        name: param.name + (isOptionalParam ? '?' : ''),
        type: { name: this.typeToString(paramType) }
      };
    });
  }

  public getCallSignature(symbol: TsSymbol) {
    const symbolType = this.checker.getTypeOfSymbolAtLocation(
      symbol,
      resolveValueDeclaration(symbol)
    );

    return symbolType.getCallSignatures()[0];
  }

  public isTaggedPublic(symbol: TsSymbol) {
    const jsDocTags = symbol.getJsDocTags(this.host.checker);
    return Boolean(jsDocTags.find(tag => tag.name === 'public'));
  }

  public getReturnDescription(symbol: TsSymbol): string | undefined {
    const tags = symbol.getJsDocTags(this.host.checker);
    const returnTag = tags.find(tag => tag.name === 'returns');
    if (!returnTag || !returnTag.text) {
      return;
    }

    return returnTag.text;
  }

  private getValuesFromUnionType(type: TsType): string | number {
    if (type.isStringLiteralType()) return `"${type.value}"`;
    if (type.isNumberLiteralType()) return `${type.value}`;
    return this.typeToString(type);
  }

  private getInfoFromUnionType(
    type: TsType
  ): {
    value: string | number;
  } & Partial<JSDoc> {
    let commentInfo = {};
    const typeSymbol = type.getSymbol();
    if (typeSymbol) {
      commentInfo = { ...this.getFullJsDocComment(typeSymbol) };
    }
    return {
      value: this.getValuesFromUnionType(type),
      ...commentInfo
    };
  }

  public getDocgenType(propType: TsType, isRequired: boolean): PropItemType {
    // When we are going to process the type, we check if this type has a constraint (is a generic type with constraint)
    const constraint = this.checker.getBaseConstraintOfType(propType);
    if (constraint) {
      // If so, we assing the property the type that is the constraint
      propType = constraint;
    }

    let propTypeString = this.typeToString(propType);
    if (this.shouldRemoveUndefinedFromOptional && !isRequired) {
      propTypeString = propTypeString.replace(' | undefined', '');
    }

    if (propType.isUnionType()) {
      if (
        this.shouldExtractValuesFromUnion ||
        (this.shouldExtractLiteralValuesFromEnum &&
          propType
            .getTypes()
            .every(
              type =>
                type.flags &
                (this.ts.TypeFlags.StringLiteral |
                  this.ts.TypeFlags.NumberLiteral |
                  this.ts.TypeFlags.EnumLiteral |
                  this.ts.TypeFlags.Undefined)
            ))
      ) {
        // Order members by their printed type (e.g. `Enum.Member`, `"literal"`),
        // matching the order TypeScript 7 uses when printing the union.
        let value = sortByUnionOrder(propType.getTypes(), type =>
          this.checker.typeToString(type)
        ).map(type => this.getInfoFromUnionType(type));

        if (this.shouldRemoveUndefinedFromOptional && !isRequired) {
          value = value.filter(option => option.value != 'undefined');
        }

        if (this.shouldSortUnions) {
          value.sort((a, b) =>
            a.value.toString().localeCompare(b.value.toString())
          );
        }

        return {
          name: 'enum',
          raw: propTypeString,
          value
        };
      }
    }

    if (this.shouldRemoveUndefinedFromOptional && !isRequired) {
      propTypeString = propTypeString.replace(' | undefined', '');
    }

    return { name: propTypeString };
  }

  public getPropsInfo(
    propsObj: TsSymbol,
    defaultProps: StringIndexedObject<string> = {}
  ): Props {
    const propsDeclaration = resolveValueDeclaration(propsObj);
    if (!propsDeclaration) {
      return {};
    }

    const propsType = this.checker.getTypeOfSymbolAtLocation(
      propsObj,
      propsDeclaration
    );
    const baseProps = propsType.getApparentProperties();
    let propertiesOfProps = baseProps;

    if (propsType.isUnionType() || propsType.isIntersectionType()) {
      propertiesOfProps = [
        // Resolve extra properties in the union/intersection
        ...(propertiesOfProps = getAllPossibleProperties(
          this.ts,
          propsType.getTypes(),
          propsType
        )),
        // But props we already have override those as they are already correct.
        ...baseProps
      ];

      if (!propertiesOfProps.length) {
        const subTypes = getAllPossibleProperties(
          this.ts,
          propsType
            .getTypes()
            .reduce<TsType[]>(
              (all, t) => [
                ...all,
                ...(t.isUnionType() || t.isIntersectionType()
                  ? t.getTypes()
                  : [])
              ],
              []
            )
        );

        propertiesOfProps = [...subTypes, ...baseProps];
      }
    }

    const result: Props = {};

    propertiesOfProps.forEach(prop => {
      const propName = prop.name;
      const parent = getParentType(this.host, prop);
      const cacheKey = `${parent?.fileName}_${propName}`;
      if (this.propertiesOfPropsCache.has(cacheKey)) {
        result[propName] = this.propertiesOfPropsCache.get(
          cacheKey
        ) as PropItem;
      } else {
        // Find type of prop by looking in context of the props object itself.
        const propType = this.checker.getTypeOfSymbolAtLocation(
          prop,
          propsDeclaration
        );

        const jsDocComment = this.findDocComment(prop);
        const hasCodeBasedDefault = defaultProps[propName] !== undefined;

        let defaultValue: { value: any } | null = null;

        if (hasCodeBasedDefault) {
          defaultValue = { value: defaultProps[propName] };
        } else if (jsDocComment.tags.default) {
          defaultValue = { value: jsDocComment.tags.default };
        }

        const parents = getDeclarations(this.host, prop);
        const declarations = resolveDeclarations(prop);
        const baseProp = baseProps.find(p => p.name === propName);

        const required =
          !isOptional(this.ts, prop) &&
          !hasCodeBasedDefault &&
          // If in a intersection or union check original declaration for "?"
          // @ts-ignore
          declarations.every(d => !d.questionToken) &&
          (!baseProp || !isOptional(this.ts, baseProp));

        const type = jsDocComment.tags.type
          ? {
              name: jsDocComment.tags.type
            }
          : this.getDocgenType(propType, required);

        const propTags = this.shouldIncludePropTagMap
          ? { tags: jsDocComment.tags }
          : {};
        const description = this.shouldIncludePropTagMap
          ? jsDocComment.description.replace(/\r\n/g, '\n')
          : jsDocComment.fullComment.replace(/\r\n/g, '\n');

        const propItem: PropItem = {
          defaultValue,
          description: description,
          name: propName,
          parent,
          declarations: parents,
          required,
          type,
          ...propTags
        };
        if (parent?.fileName.includes('node_modules')) {
          this.propertiesOfPropsCache.set(
            `${parent.fileName}_${propName}`,
            propItem
          );
        }
        result[propName] = propItem;
      }
    });

    return result;
  }

  public findDocComment(symbol: TsSymbol): JSDoc {
    const comment = this.getFullJsDocComment(symbol);
    if (comment.fullComment || comment.tags.default) {
      return comment;
    }

    const rootSymbols = this.checker.getRootSymbols(symbol);
    const commentsOnRootSymbols = rootSymbols
      .filter(x => !sameSymbol(x, symbol))
      .map(x => this.getFullJsDocComment(x))
      .filter(x => !!x.fullComment || !!comment.tags.default);

    if (commentsOnRootSymbols.length) {
      return commentsOnRootSymbols[0];
    }

    return defaultJSDoc;
  }

  /**
   * Extracts a full JsDoc comment from a symbol, even
   * though TypeScript has broken down the JsDoc comment into plain
   * text and JsDoc tags.
   */
  public getFullJsDocComment(symbol: TsSymbol): JSDoc {
    // in some cases this can be undefined (Pick<Type, 'prop1'|'prop2'>)
    if (symbol.getDocumentationComment === undefined) {
      return defaultJSDoc;
    }

    let mainComment = symbol.getDocumentationComment(this.host.checker);

    if (mainComment) {
      mainComment = mainComment.replace(/\r\n/g, '\n');
    }

    const tags = symbol.getJsDocTags(this.host.checker) || [];

    const tagComments: string[] = [];
    const tagMap: StringIndexedObject<string> = {};

    tags.forEach(tag => {
      const trimmedText = (tag.text || '').trim();
      const currentValue = tagMap[tag.name];
      tagMap[tag.name] = currentValue
        ? currentValue + '\n' + trimmedText
        : trimmedText;

      if (['default', 'type'].indexOf(tag.name) < 0) {
        tagComments.push(formatTag(tag));
      }
    });

    return {
      description: mainComment,
      fullComment: (mainComment + '\n' + tagComments.join('\n')).trim(),
      tags: tagMap
    };
  }

  getFunctionStatement(statement: ts.Statement) {
    if (this.ts.isFunctionDeclaration(statement)) {
      return statement;
    }

    if (this.ts.isVariableStatement(statement)) {
      let initializer =
        statement.declarationList &&
        statement.declarationList.declarations[0].initializer;

      // Look at forwardRef function argument
      if (initializer && this.ts.isCallExpression(initializer)) {
        const symbol = this.checker.getSymbolAtLocation(initializer.expression);
        if (!symbol || symbol.name !== 'forwardRef') return;
        initializer = initializer.arguments[0];
      }

      if (
        initializer &&
        (this.ts.isArrowFunction(initializer) ||
          this.ts.isFunctionExpression(initializer))
      ) {
        return initializer;
      }
    }
  }

  public extractDefaultPropsFromComponent(
    symbol: TsSymbol,
    source: ts.SourceFile
  ) {
    let possibleStatements = [
      ...source.statements
        // ensure that name property is available
        .filter(stmt => !!(stmt as ts.ClassDeclaration).name)
        .filter(stmt =>
          sameSymbol(
            this.checker.getSymbolAtLocation(
              (stmt as ts.ClassDeclaration).name!
            ),
            symbol
          )
        ),
      ...source.statements.filter(
        stmt =>
          this.ts.isExpressionStatement(stmt) ||
          this.ts.isVariableStatement(stmt)
      )
    ];

    return possibleStatements.reduce((res, statement) => {
      if (statementIsClassDeclaration(statement) && statement.members.length) {
        const possibleDefaultProps = statement.members.filter(
          member =>
            member.name &&
            getPropertyName(this.ts, member.name) === 'defaultProps'
        );

        if (!possibleDefaultProps.length) {
          return res;
        }

        const defaultProps = possibleDefaultProps[0];
        let initializer = (defaultProps as ts.PropertyDeclaration).initializer;
        if (!initializer) {
          return res;
        }
        let properties = (initializer as ts.ObjectLiteralExpression).properties;

        while (this.ts.isIdentifier(initializer as ts.Identifier)) {
          const defaultPropsReference = this.checker.getSymbolAtLocation(
            initializer as ts.Node
          );
          if (defaultPropsReference) {
            const declarations = resolveDeclarations(defaultPropsReference);

            if (declarations.length) {
              if (this.ts.isImportSpecifier(declarations[0])) {
                var symbol = this.checker.getSymbolAtLocation(
                  declarations[0].name
                );
                if (!symbol) {
                  continue;
                }
                var aliasedSymbol = this.checker.getAliasedSymbol(symbol);
                const aliasedDeclarations =
                  aliasedSymbol && resolveDeclarations(aliasedSymbol);
                if (aliasedDeclarations && aliasedDeclarations.length) {
                  initializer = (aliasedDeclarations[0] as ts.VariableDeclaration)
                    .initializer;
                } else {
                  continue;
                }
              } else {
                initializer = (declarations[0] as ts.VariableDeclaration)
                  .initializer;
              }
              properties = (initializer as ts.ObjectLiteralExpression)
                .properties;
            }
          }
        }

        let propMap = {};

        if (properties) {
          propMap = this.getPropMap(
            properties as ts.NodeArray<ts.PropertyAssignment>
          );
        }

        return {
          ...res,
          ...propMap
        };
      } else if (statementIsStatelessWithDefaultProps(statement)) {
        let propMap = {};
        (statement as ts.ExpressionStatement).getChildren().forEach(child => {
          let { right } = child as ts.BinaryExpression;

          if (right && this.ts.isIdentifier(right)) {
            const value = this.checker.getSymbolAtLocation(right);
            const valueDeclaration = value && resolveValueDeclaration(value);

            if (
              valueDeclaration &&
              this.ts.isVariableDeclaration(valueDeclaration) &&
              valueDeclaration.initializer
            ) {
              right = valueDeclaration.initializer;
            }
          }

          if (right) {
            const { properties } = right as ts.ObjectLiteralExpression;
            if (properties) {
              propMap = this.getPropMap(
                properties as ts.NodeArray<ts.PropertyAssignment>
              );
            }
          }
        });
        return {
          ...res,
          ...propMap
        };
      } else {
      }

      const functionStatement = this.getFunctionStatement(statement);

      // Extracting default values from props destructuring
      if (
        functionStatement &&
        functionStatement.parameters &&
        functionStatement.parameters.length
      ) {
        const { name } = functionStatement.parameters[0];

        if (this.ts.isObjectBindingPattern(name)) {
          return {
            ...res,
            ...this.getPropMap(name.elements)
          };
        }
      }

      return res;
    }, {});
  }

  public getLiteralValueFromImportSpecifier(
    property: ts.ImportSpecifier
  ): string | boolean | number | null | undefined {
    if (this.ts.isImportSpecifier(property)) {
      const symbol = this.checker.getSymbolAtLocation(property.name);

      if (!symbol) {
        return null;
      }

      const aliasedSymbol = this.checker.getAliasedSymbol(symbol);
      const aliasedDeclarations =
        aliasedSymbol && resolveDeclarations(aliasedSymbol);
      if (aliasedDeclarations && aliasedDeclarations.length) {
        return this.getLiteralValueFromPropertyAssignment(
          aliasedDeclarations[0] as ts.BindingElement
        );
      }

      return null;
    }

    return null;
  }

  public getLiteralValueFromPropertyAssignment(
    property: ts.PropertyAssignment | ts.BindingElement
  ): string | boolean | number | null | undefined {
    let { initializer } = property;

    // Shorthand properties, so inflect their actual value
    if (!initializer) {
      if (this.ts.isShorthandPropertyAssignment(property)) {
        const symbol = this.checker.getShorthandAssignmentValueSymbol(property);
        const decl =
          symbol &&
          (resolveValueDeclaration(symbol) as
            | ts.VariableDeclaration
            | undefined);

        if (decl && decl.initializer) {
          initializer = decl.initializer!;
        }
      }
    }

    if (!initializer) {
      return undefined;
    }

    // Literal values
    switch (initializer.kind) {
      case this.ts.SyntaxKind.FalseKeyword:
        return this.savePropValueAsString ? 'false' : false;
      case this.ts.SyntaxKind.TrueKeyword:
        return this.savePropValueAsString ? 'true' : true;
      case this.ts.SyntaxKind.StringLiteral:
        return (initializer as ts.StringLiteral).text.trim();
      case this.ts.SyntaxKind.PrefixUnaryExpression:
        return this.savePropValueAsString
          ? initializer.getFullText().trim()
          : Number((initializer as ts.PrefixUnaryExpression).getFullText());
      case this.ts.SyntaxKind.NumericLiteral:
        return this.savePropValueAsString
          ? `${(initializer as ts.NumericLiteral).text}`
          : Number((initializer as ts.NumericLiteral).text);
      case this.ts.SyntaxKind.NullKeyword:
        return this.savePropValueAsString ? 'null' : null;
      case this.ts.SyntaxKind.Identifier:
        if ((initializer as ts.Identifier).text === 'undefined') {
          return 'undefined';
        }

        const symbol = this.checker.getSymbolAtLocation(
          initializer as ts.Identifier
        );

        const declarations = symbol ? resolveDeclarations(symbol) : [];
        if (declarations.length) {
          if (this.ts.isImportSpecifier(declarations[0])) {
            return this.getLiteralValueFromImportSpecifier(
              declarations[0] as ts.ImportSpecifier
            );
          }

          return this.getLiteralValueFromPropertyAssignment(
            declarations[0] as ts.BindingElement
          );
        }

        return null;
      case this.ts.SyntaxKind.PropertyAccessExpression: {
        const symbol = this.checker.getSymbolAtLocation(
          initializer as ts.PropertyAccessExpression
        );

        const declarations = symbol ? resolveDeclarations(symbol) : [];
        if (declarations.length) {
          const declaration = declarations[0];

          if (
            this.ts.isBindingElement(declaration) ||
            this.ts.isPropertyAssignment(declaration)
          ) {
            return this.getLiteralValueFromPropertyAssignment(declaration);
          }
        }
      }
      case this.ts.SyntaxKind.ObjectLiteralExpression:
      default:
        try {
          return initializer.getText();
        } catch (e) {
          return null;
        }
    }
  }

  public getPropMap(
    properties: ts.NodeArray<ts.PropertyAssignment | ts.BindingElement>
  ): StringIndexedObject<string | boolean | number | null> {
    return properties.reduce((acc, property) => {
      const propertyName = getPropertyName(
        this.ts,
        this.ts.isBindingElement(property)
          ? property.propertyName || property.name
          : property.name
      );
      if (this.ts.isSpreadAssignment(property) || !propertyName) {
        return acc;
      }

      const literalValue = this.getLiteralValueFromPropertyAssignment(property);

      if (
        typeof literalValue === 'string' ||
        typeof literalValue === 'number' ||
        typeof literalValue === 'boolean' ||
        literalValue === null
      ) {
        acc[propertyName] = literalValue;
      }

      return acc;
    }, {} as StringIndexedObject<string | boolean | number | null>);
  }
}

function statementIsClassDeclaration(
  statement: ts.Statement
): statement is ts.ClassDeclaration {
  return !!(statement as ts.ClassDeclaration).members;
}

function statementIsStatelessWithDefaultProps(
  statement: ts.Statement
): boolean {
  const children = (statement as ts.ExpressionStatement).getChildren();
  for (const child of children) {
    const { left } = child as ts.BinaryExpression;
    if (left) {
      const { name } = left as ts.PropertyAccessExpression;
      if (name && name.text === 'defaultProps') {
        return true;
      }
    }
  }
  return false;
}

function getPropertyName(
  t: TsApi,
  name: ts.PropertyName | ts.BindingPattern
): string | null {
  switch (name.kind) {
    case t.SyntaxKind.NumericLiteral:
    case t.SyntaxKind.StringLiteral:
    case t.SyntaxKind.Identifier:
      return (name as ts.Identifier).text;
    case t.SyntaxKind.ComputedPropertyName:
      return name.getText();
    default:
      return null;
  }
}

function formatTag(tag: TsJsDocTag) {
  let result = '@' + tag.name;
  if (tag.text) {
    result += ' ' + tag.text;
  }
  return result;
}

function getTextValueOfClassMember(
  t: TsApi,
  classDeclaration: ts.ClassDeclaration,
  memberName: string
): string {
  const classDeclarationMembers = classDeclaration.members || [];
  const [textValue] =
    classDeclarationMembers &&
    classDeclarationMembers
      .filter(member => t.isPropertyDeclaration(member))
      .filter(member => {
        const name = t.getNameOfDeclaration(member) as ts.Identifier;
        return name && name.text === memberName;
      })
      .map(member => {
        const property = member as ts.PropertyDeclaration;
        return (
          property.initializer && (property.initializer as ts.Identifier).text
        );
      });

  return textValue || '';
}

/**
 * Counts the top-level, non-exported functions of `source` that have property assignments
 * (`Component.displayName = '...'`).
 */
function countLocalsWithExports(t: TsApi, source: ts.SourceFile): number {
  const assignedNames = new Set<string>();
  for (const statement of source.statements) {
    if (!t.isExpressionStatement(statement)) {
      continue;
    }
    const expression = statement.expression as ts.BinaryExpression;
    const left = expression.left as ts.PropertyAccessExpression | undefined;
    if (
      left &&
      t.isPropertyAccessExpression(left) &&
      t.isIdentifier(left.expression)
    ) {
      assignedNames.add(left.expression.text);
    }
  }
  const isFunctionLike = (node: ts.Node | undefined) =>
    !!node && (t.isArrowFunction(node) || t.isFunctionExpression(node));

  let count = 0;
  for (const statement of source.statements) {
    if (
      t.getCombinedModifierFlags((statement as unknown) as ts.Declaration) &
      t.ModifierFlags.Export
    ) {
      continue;
    }
    if (t.isFunctionDeclaration(statement) && statement.name) {
      count += assignedNames.has(statement.name.text) ? 1 : 0;
    } else if (t.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          t.isIdentifier(declaration.name) &&
          isFunctionLike(declaration.initializer) &&
          assignedNames.has(declaration.name.text)
        ) {
          count++;
        }
      }
    }
  }
  return count;
}

/**
 * For a `Component.displayName = '...'` statement, the name of the component
 * the assignment belongs to.
 */
function getAssignmentOwnerName(
  t: TsApi,
  statement: ts.ExpressionStatement
): string | undefined {
  const expression = statement.expression as ts.BinaryExpression;
  const left = expression && (expression.left as ts.PropertyAccessExpression);
  const owner = left && (left.expression as ts.Identifier);
  return owner && t.isIdentifier(owner) ? owner.text : undefined;
}

function getTextValueOfFunctionProperty(
  host: ParserHost,
  exp: TsSymbol,
  source: ts.SourceFile,
  propertyName: string
) {
  const t = host.ts;
  const identifierStatements: [string, string][] = source.statements
    .filter(statement => t.isExpressionStatement(statement))
    .filter(statement => {
      const expr = (statement as ts.ExpressionStatement)
        .expression as ts.BinaryExpression;

      const hasOneLocalExport = countLocalsWithExports(t, source) === 1;

      if (hasOneLocalExport) {
        return (
          expr.left &&
          (expr.left as ts.PropertyAccessExpression).name &&
          (expr.left as ts.PropertyAccessExpression).name.text === propertyName
        );
      }

      /**
       * Ensure the .displayName is for the currently processing function.
       *
       * This avoids the following situations:
       *
       *  - A file has multiple functions, one has `.displayName`, and all
       *    functions ends up with that same `.displayName` value.
       *
       *  - A file has multiple functions, each with a different
       *    `.displayName`, but the first is applied to all of them.
       */
      const assignmentOwnerName = getAssignmentOwnerName(
        t,
        statement as ts.ExpressionStatement
      );

      return (
        expr.left &&
        (expr.left as ts.PropertyAccessExpression).name &&
        (expr.left as ts.PropertyAccessExpression).name.text === propertyName &&
        assignmentOwnerName === exp.escapedName
      );
    })
    .filter(statement => {
      return t.isStringLiteral(
        ((statement as ts.ExpressionStatement)
          .expression as ts.BinaryExpression).right
      );
    })
    .map(statement => {
      const expressionStatement = (statement as ts.ExpressionStatement)
        .expression as ts.BinaryExpression;
      const name = ((expressionStatement.left as ts.PropertyAccessExpression)
        .expression as ts.Identifier).text;
      const value = (expressionStatement.right as ts.Identifier).text;
      return [name, value];
    });

  if (identifierStatements.length > 0) {
    const locatedStatement = identifierStatements.find(
      statement => statement[0] === exp.escapedName
    );
    if (locatedStatement) {
      return locatedStatement[1];
    }
    return identifierStatements[0][1] || '';
  }

  return '';
}

function computeComponentName(
  host: ParserHost,
  exp: TsSymbol,
  source: ts.SourceFile,
  customComponentTypes: ParserOptions['customComponentTypes'] = []
) {
  const t = host.ts;
  const exportName = exp.name;

  const statelessDisplayName = getTextValueOfFunctionProperty(
    host,
    exp,
    source,
    'displayName'
  );

  const valueDeclaration = resolveValueDeclaration(exp);
  const statefulDisplayName =
    valueDeclaration &&
    t.isClassDeclaration(valueDeclaration) &&
    getTextValueOfClassMember(t, valueDeclaration, 'displayName');

  if (statelessDisplayName || statefulDisplayName) {
    return statelessDisplayName || statefulDisplayName || '';
  }

  const defaultComponentTypes = [
    'default',
    '__function',
    'Stateless',
    'StyledComponentClass',
    'StyledComponent',
    'IStyledComponent',
    'FunctionComponent',
    'StatelessComponent',
    'ForwardRefExoticComponent',
    'MemoExoticComponent'
  ];

  const supportedComponentTypes = [
    ...defaultComponentTypes,
    ...customComponentTypes
  ];

  if (supportedComponentTypes.indexOf(exportName) !== -1) {
    return getDefaultExportForFile(source);
  } else {
    return exportName;
  }
}

// Default export for a file: named after file
export function getDefaultExportForFile(source: ts.SourceFile) {
  const name = path.basename(source.fileName).split('.')[0];
  const filename =
    name === 'index' ? path.basename(path.dirname(source.fileName)) : name;

  // JS identifiers must starts with a letter, and contain letters and/or numbers
  // So, you could not take filename as is
  const identifier = filename
    .replace(/^[^A-Z]*/gi, '')
    .replace(/[^A-Z0-9]*/gi, '');

  return identifier.length ? identifier : 'DefaultName';
}

function isTypeLiteral(t: TsApi, node: ts.Node): node is ts.TypeLiteralNode {
  return node.kind === t.SyntaxKind.TypeLiteral;
}

function getDeclarations(
  host: ParserHost,
  prop: TsSymbol
): ParentType[] | undefined {
  const t = host.ts;
  const declarations = resolveDeclarations(prop);

  if (declarations.length === 0) {
    return undefined;
  }

  const parents: ParentType[] = [];

  for (let declaration of declarations) {
    const { parent } = declaration;

    if (
      !isTypeLiteral(t, parent) &&
      !isInterfaceOrTypeAliasDeclaration(t, parent)
    ) {
      continue;
    }

    const parentName = isInterfaceOrTypeAliasDeclaration(t, parent)
      ? parent.name.text
      : 'TypeLiteral';

    const fileName = host.getFileName(
      (parent as
        | InterfaceOrTypeAliasDeclaration
        | ts.TypeLiteralNode).getSourceFile()
    );

    parents.push({
      fileName: trimFileName(fileName),
      name: parentName
    });
  }

  return parents;
}

function getParentType(
  host: ParserHost,
  prop: TsSymbol
): ParentType | undefined {
  const t = host.ts;
  const declarations = resolveDeclarations(prop);

  if (declarations.length === 0) {
    return undefined;
  }

  // Props can be declared only in one place
  const { parent } = declarations[0];

  if (!isInterfaceOrTypeAliasDeclaration(t, parent)) {
    return undefined;
  }

  const parentName = parent.name.text;
  const fileName = host.getFileName(parent.getSourceFile());

  return {
    fileName: trimFileName(fileName),
    name: parentName
  };
}

function isInterfaceOrTypeAliasDeclaration(
  t: TsApi,
  node: ts.Node
): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration {
  return (
    node.kind === t.SyntaxKind.InterfaceDeclaration ||
    node.kind === t.SyntaxKind.TypeAliasDeclaration
  );
}

function parseWithProgramProvider(
  filePathOrPaths: string | string[],
  compilerOptions: ts.CompilerOptions,
  parserOpts: ParserOptions,
  programProvider?: () => ts.Program
): ComponentDoc[] {
  const filePaths = Array.isArray(filePathOrPaths)
    ? filePathOrPaths
    : [filePathOrPaths];

  if (getImplementation(parserOpts) === 'native') {
    if (programProvider) {
      throw new Error(
        'react-docgen-typescript: `parseWithProgramProvider` expects a classic `ts.Program` ' +
          'and is not supported with the `typescript: "native"` parser option.'
      );
    }

    const session = new NativeSession();
    try {
      const host = session.createProgram(
        filePaths,
        toNativeCompilerOptions(withDefaultTypes(compilerOptions))
      );
      return parseProgram(host, filePaths, parserOpts);
    } finally {
      session.dispose();
    }
  }

  let program: ts.Program;
  if (programProvider) {
    program = programProvider();
  } else {
    const ts = getClassicTypeScript();
    program = ts.createProgram(filePaths, withDefaultTypes(compilerOptions));
  }

  return parseProgram(getClassicHost(program), filePaths, parserOpts);
}

function parseProgram(
  host: ParserHost,
  filePaths: string[],
  parserOpts: ParserOptions
): ComponentDoc[] {
  const parser = new Parser(host, parserOpts);
  const t = host.ts;

  const checker = host.checker;

  return filePaths
    .map(filePath => host.getSourceFile(filePath))
    .filter(
      (sourceFile): sourceFile is ts.SourceFile =>
        typeof sourceFile !== 'undefined'
    )
    .reduce<ComponentDoc[]>((docs, sourceFile) => {
      const moduleSymbol = checker.getSymbolAtLocation(sourceFile);

      if (!moduleSymbol) {
        return docs;
      }

      const exports = checker.getExportsOfModule(moduleSymbol);
      const componentDocs: ComponentDoc[] = [];
      const exportsAndMembers: TsSymbol[] = [];

      // Examine each export to determine if it's on object which may contain components
      exports.forEach(exp => {
        // Push symbol for extraction to maintain existing behavior
        exportsAndMembers.push(exp);
        // Determine if the export symbol is an object
        if (!parser.isPlainObjectType(exp)) {
          return;
        }
        const typeSymbol = parser.getTypeSymbol(exp);
        if (typeSymbol) {
          typeSymbol.getMembers().forEach(member => {
            exportsAndMembers.push(member);
          });
        }
      });

      // First document all components
      exportsAndMembers.forEach(exp => {
        const doc = parser.getComponentInfo(
          exp,
          sourceFile,
          parserOpts.componentNameResolver,
          parserOpts.customComponentTypes
        );

        if (doc) {
          componentDocs.push(doc);
        }

        const componentExports = parser.getComponentExports(exp);
        if (!componentExports) {
          return;
        }

        // Then document any static sub-components
        componentExports.exports.forEach(symbol => {
          if (symbol.flags & t.SymbolFlags.Prototype) {
            return;
          }

          if (symbol.flags & t.SymbolFlags.Method) {
            const signature = parser.getCallSignature(symbol);
            const returnType = checker.typeToString(signature.getReturnType());

            if (returnType !== 'Element') {
              return;
            }
          }

          const doc = parser.getComponentInfo(
            symbol,
            sourceFile,
            parserOpts.componentNameResolver,
            parserOpts.customComponentTypes
          );

          if (doc) {
            const prefix =
              componentExports.symbol.escapedName === 'default'
                ? ''
                : `${componentExports.symbol.escapedName}.`;

            componentDocs.push({
              ...doc,
              displayName: `${prefix}${symbol.escapedName}`
            });
          }
        });
      });

      // Remove any duplicates (for HOC where the names are the same)
      const componentDocsNoDuplicates = componentDocs.reduce(
        (prevVal, comp) => {
          const duplicate = prevVal.find(compDoc => {
            return compDoc!.displayName === comp!.displayName;
          });
          if (duplicate) return prevVal;
          return [...prevVal, comp];
        },
        [] as ComponentDoc[]
      );

      const filteredComponentDocs = componentDocsNoDuplicates.filter(
        (comp, index, comps) =>
          comps
            .slice(index + 1)
            .every(innerComp => innerComp!.displayName !== comp!.displayName)
      );

      return [...docs, ...filteredComponentDocs];
    }, []);
}
