// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';
import { ParserHost } from './api';
import { createClassicHost } from './classicAdapter';

let classicTs: typeof ts | undefined;

/**
 * Lazily loads the classic (JavaScript) TypeScript implementation, so that users
 * running TypeScript 7 do not need a classic `typescript` install.
 */
export function getClassicTypeScript(): typeof ts {
  if (!classicTs) {
    const loaded: typeof ts = require('typescript');
    if (typeof loaded.createProgram !== 'function') {
      throw new Error(
        `react-docgen-typescript: the installed "typescript" package (${loaded.version}) ` +
          'does not provide the classic compiler API. ' +
          'A `ts.Program` can only be used with TypeScript 6.'
      );
    }
    classicTs = loaded;
  }
  return classicTs;
}

export function getClassicHost(program: ts.Program): ParserHost {
  return createClassicHost(getClassicTypeScript(), program);
}
