// Only used for types: the import is elided from the emitted JavaScript.
import * as ts from 'typescript';
import { ParserHost } from './api';
import { createClassicHost } from './classicAdapter';

let classicTs: typeof ts | undefined;

/**
 * Lazily loads the classic (JavaScript) TypeScript implementation, so that users
 * opting into the native implementation do not need a classic `typescript` install.
 */
export function getClassicTypeScript(): typeof ts {
  if (!classicTs) {
    const loaded: typeof ts = require('typescript');
    if (typeof loaded.createProgram !== 'function') {
      throw new Error(
        `react-docgen-typescript: the installed "typescript" package (${loaded.version}) ` +
          'does not provide the classic compiler API. ' +
          'TypeScript 7+ is only supported with the `typescript: "native"` parser option.'
      );
    }
    classicTs = loaded;
  }
  return classicTs;
}

export function getClassicHost(program: ts.Program): ParserHost {
  return createClassicHost(getClassicTypeScript(), program);
}
