/**
 * Module resolution hooks: extensionless TS imports, the way Forge's bundler resolves them.
 *
 * `forge build` uses ts-loader with CommonJS resolution, so every app import is written
 * extensionless (`import { compileContext } from '../core/compiler'`). Node's ESM resolver
 * refuses those and demands a real extension.
 *
 * These hooks make the offline harness read the same source files with the same semantics:
 *   1. resolve an extensionless relative specifier to `<spec>.ts` when that file exists;
 *   2. do the same for explicit `.js` specifiers that are really `.ts` files on disk, which is
 *      how TypeScript's `node16` output convention looks before compilation.
 *
 * Nothing here changes runtime behaviour of the app, only which file satisfies an import.
 */

import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} specifier
 * @param {object} context
 * @param {(specifier: string, context: object) => Promise<{ url: string, shortCircuit?: boolean } | undefined>} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
  const isFileUrl = specifier.startsWith('file:');

  if (!isRelative && !isFileUrl) {
    return nextResolve(specifier, context);
  }

  const parentUrl = context.parentURL ?? pathToFileURL(`${process.cwd()}/`).href;
  const asPath = isFileUrl ? fileURLToPath(specifier) : fileURLToPath(new URL(specifier, parentUrl));

  const candidates = [];
  if (/\.(js|mjs|cjs)$/.test(asPath)) {
    // `./x.js` may be the compiled name of `./x.ts` on disk.
    candidates.push(asPath.replace(/\.(js|mjs|cjs)$/, '.ts'));
    candidates.push(asPath.replace(/\.(js|mjs|cjs)$/, '.tsx'));
  } else if (!/\.[a-z]+$/i.test(asPath)) {
    for (const ext of TS_EXTENSIONS) candidates.push(`${asPath}${ext}`);
    for (const ext of TS_EXTENSIONS) candidates.push(`${asPath}/index${ext}`);
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return { url: pathToFileURL(candidate).href, shortCircuit: true, format: 'module-typescript' };
    }
  }

  // `.js` specifier with no `.ts` sibling must resolve normally (real .js files exist).
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.ts') || url.endsWith('.tsx')) {
    return nextLoad(url, { ...context, format: 'module-typescript' });
  }
  return nextLoad(url, context);
}

export { existsSync };
