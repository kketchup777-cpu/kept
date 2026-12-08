/**
 * Node module resolution hook for the offline harness.
 *
 * Why this exists: `forge lint` / `forge build` bundle app code with ts-loader configured for
 * CommonJS, which means app imports must be **extensionless** (`./compiler`, not
 * `./compiler.ts`). Node's native ESM resolver, on the other hand, requires a real file
 * extension. Rather than duplicating modules or shipping a second source tree, the offline
 * tests and eval gates load this hook, which teaches Node the same resolution rule Forge uses.
 *
 * Production is unaffected: inside Forge, `forge build` does the bundling and this file is
 * never loaded.
 *
 * Registered with `node --import ./scripts/resolve-ts.mjs …`.
 * The `register()` deprecation notice is suppressed below because it is noise on every gate;
 * the replacement `registerHooks()` is synchronous and cannot host these async hooks.
 */

import { register } from 'node:module';

const originalEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning, ...rest) => {
  const text = typeof warning === 'string' ? warning : String(warning?.message ?? '');
  if (text.includes('module.register() is deprecated')) return;
  return originalEmitWarning(warning, ...rest);
});

register(new URL('./ts-extension-hooks.mjs', import.meta.url).href);
