import type typescript from 'typescript';
import { version } from 'typescript/package.json';

/** TypeScript, from the copy `bun install` precompiles because it starts several times faster, or else the package itself. */
function load(): typeof typescript {
  try {
    const compiled: typeof typescript = require('../node_modules/.cache/nicoslop/typescript.js');
    if (compiled.version === version) return compiled;
  } catch {
    // Installed without scripts, so there is no precompiled copy.
  }
  return require('typescript');
}

export const ts = load();
