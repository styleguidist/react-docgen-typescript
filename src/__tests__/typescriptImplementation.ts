import { assert } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import * as parser from '../parser';
import { ComponentDoc } from '../parser';
import {
  loadNativeTypeScript,
  loadTypeScript,
  setPackageCandidates
} from '../typescript/load';
import { Implementation, isNative, withImplementation } from './implementation';
import { fixturePath } from './testUtils';

const dataDirectory = path.join(__dirname, '../../src/__tests__/data');

const typescriptLib = /node_modules\/(?:typescript|@typescript\/[^/]+)\/lib\//;

function listFixtures(directory: string): string[] {
  return fs.readdirSync(directory).reduce<string[]>((files, name) => {
    const file = path.join(directory, name);
    if (fs.statSync(file).isDirectory()) {
      return [...files, ...listFixtures(file)];
    }
    return /\.tsx?$/.test(name) ? [...files, file] : files;
  }, []);
}

/**
 * Makes results comparable across implementations:
 * - object keys are sorted (property order may differ, see README),
 * - TypeScript's own lib files live in different packages.
 */
function canonicalize(value: any): any {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((result: any, key) => {
        result[key] = canonicalize(value[key]);
        return result;
      }, {});
  }
  if (typeof value === 'string') {
    return value.replace(
      new RegExp(typescriptLib.source, 'g'),
      'node_modules/<typescript>/lib/'
    );
  }
  return value;
}

/** Props declared in TypeScript's own lib files: their docs differ between TypeScript versions. */
function withoutTypeScriptLibProps(docs: ComponentDoc[]): ComponentDoc[] {
  return docs.map(doc => {
    const props: ComponentDoc['props'] = {};
    Object.keys(doc.props).forEach(name => {
      const prop = doc.props[name];
      if (!(prop.parent && typescriptLib.test(prop.parent.fileName))) {
        props[name] = prop;
      }
    });
    return { ...doc, props };
  });
}

function parseWith(
  implementation: Implementation,
  file: string,
  parserOpts: parser.ParserOptions = {}
): ComponentDoc[] {
  return withImplementation(implementation, () =>
    withoutTypeScriptLibProps(parser.parse(file, parserOpts))
  );
}

// These tests switch between implementations themselves, so they only need to run once.
(isNative ? describe.skip : describe)('typescript detection', () => {
  afterEach(() => setPackageCandidates(['typescript']));

  it('prefers `@typescript/native` over `typescript`', () => {
    setPackageCandidates(['@typescript/native', 'typescript']);
    const loaded = loadTypeScript();
    assert.equal(loaded.kind, 'native');
    assert.equal(loaded.packageName, '@typescript/native');
  });

  it('falls back to `typescript` when `@typescript/native` is not installed', () => {
    setPackageCandidates(['@typescript/not-installed', 'typescript']);
    const loaded = loadTypeScript();
    assert.equal(loaded.kind, 'classic');
    assert.equal(loaded.packageName, 'typescript');
  });

  it('reports when no supported TypeScript is installed', () => {
    setPackageCandidates(['@typescript/not-installed']);
    assert.throws(
      () => parser.parse(fixturePath('Column')),
      /no supported TypeScript found.*"@typescript\/not-installed" is not installed/
    );
  });

  it('accepts a TypeScript 6 program when `parse` would use TypeScript 7', () => {
    const ts = require('typescript');
    const file = fixturePath('Column');
    const [doc] = withImplementation('native', () =>
      parser
        .withDefaultConfig()
        .parseWithProgramProvider(file, () =>
          ts.createProgram([file], parser.defaultOptions)
        )
    );
    assert.equal(doc.displayName, 'Column');
  });

  ['createProgram', 'createSnapshot'].forEach(source => {
    it(`accepts a TypeScript 7 program from ${source} and leaves it open`, () => {
      withImplementation('native', () => {
        const { sync } = loadNativeTypeScript();
        const file = fixturePath('Column');
        const relative = path.relative(process.cwd(), file);
        const api = new sync.API({ cwd: process.cwd() });
        try {
          const options = { jsx: 2, strict: false };
          let program: parser.NativeProgram;
          if (source === 'createProgram') {
            program = api.createProgram([file], options);
          } else {
            const snapshot = api.createSnapshot({
              createPrograms: [{ rootFiles: [file], compilerOptions: options }]
            });
            program = snapshot.getProjects()[0].program;
          }
          const run = () =>
            parser
              .withDefaultConfig()
              .parseWithProgramProvider(relative, () => program);

          const [first] = run();
          const [second] = run();
          const [expected] = parseWith('native', relative);
          assert.equal(first.filePath, relative);
          assert.deepEqual(
            canonicalize(withoutTypeScriptLibProps([first])),
            canonicalize([expected])
          );
          assert.deepEqual(second, first);
        } finally {
          api.close();
        }
      });
    });
  });

  it('does not load the `typescript` package when TypeScript 7 is loaded from the alias', () => {
    const Module = require('module');
    const originalLoad = Module._load;
    const libDirectory = path.join(__dirname, '..');
    const isLibModule = (id: string) =>
      id.startsWith(libDirectory) && !id.includes('__tests__');
    const cachedModules = Object.keys(require.cache).filter(isLibModule);
    const savedModules = cachedModules.map(id => require.cache[id]);
    cachedModules.forEach(id => delete require.cache[id]);

    Module._load = function(request: string, ...rest: unknown[]) {
      if (request === 'typescript') {
        throw new Error('the typescript package was loaded');
      }
      return originalLoad.call(this, request, ...rest);
    };
    try {
      const freshParser: typeof parser = require('../parser');
      const [doc] = freshParser.parse(fixturePath('Column'));
      assert.equal(doc.displayName, 'Column');
    } finally {
      Module._load = originalLoad;
      Object.keys(require.cache)
        .filter(isLibModule)
        .forEach(id => delete require.cache[id]);
      cachedModules.forEach((id, index) => {
        require.cache[id] = savedModules[index];
      });
    }
  });

  it('reports root files with the path they were given as', () => {
    const relative = path.relative(process.cwd(), fixturePath('Column'));
    const [classic] = parseWith('classic', relative);
    const [native] = parseWith('native', relative);
    assert.equal(classic.filePath, relative);
    assert.equal(native.filePath, relative);
  });

  it('reads a custom tsconfig with TypeScript 7', () => {
    const tsconfigPath = path.join(dataDirectory, 'tsconfig.json');
    const [doc] = withImplementation('native', () =>
      parser.withCustomConfig(tsconfigPath, {}).parse(fixturePath('Column'))
    );
    assert.equal(doc.displayName, 'Column');
  });

  (['classic', 'native'] as Implementation[]).forEach(implementation => {
    it(`applies compiler options over the tsconfig file (${implementation})`, () => {
      const tsconfigPath = path.join(dataDirectory, 'tsconfig.json');
      const file = fixturePath('Column');
      const parserOpts = {};
      const props = (compilerOptions?: { [key: string]: boolean }) =>
        withImplementation(implementation, () =>
          parser
            .withCustomConfig(tsconfigPath, parserOpts, compilerOptions)
            .parse(file)
        );
      assert.equal(props({ strict: true })[0].displayName, 'Column');
      // `strictNullChecks` changes how optional props print their types
      const loose = props({ strict: false, strictNullChecks: false });
      const strict = props({ strict: true, strictNullChecks: true });
      assert.notDeepEqual(
        Object.keys(loose[0].props).map(k => loose[0].props[k].type.name),
        Object.keys(strict[0].props).map(k => strict[0].props[k].type.name)
      );
    });
  });

  describe('produces the same documentation with TypeScript 6 and 7', () => {
    const parserOptionSets: parser.ParserOptions[] = [
      {},
      {
        shouldExtractLiteralValuesFromEnum: true,
        shouldIncludePropTagMap: true,
        savePropValueAsString: true
      }
    ];

    listFixtures(dataDirectory).forEach(file => {
      it(path.relative(dataDirectory, file), () => {
        parserOptionSets.forEach(parserOpts => {
          const classic = canonicalize(parseWith('classic', file, parserOpts));
          const native = canonicalize(parseWith('native', file, parserOpts));
          assert.deepEqual(native, classic, JSON.stringify(parserOpts));
        });
      });
    });
  });
});
