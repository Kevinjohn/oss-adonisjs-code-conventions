import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import { moduleImports } from './check-conventions.mjs';
import { lexSource } from './conventions-lexer.mjs';

/** Inspect the JavaScript that will ship. Type-only imports disappear during compilation. */
export function runtimeImports(root, pkg, files) {
  const available = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
  const development = pkg.devDependencies ?? {};
  const findings = [];
  const packed = new Set(files);
  for (const path of files) {
    if (!/^build\/.*\.[cm]?js$/.test(path)) continue;
    const source = readFileSync(join(root, path), 'utf8');
    for (const { specifier, line } of moduleImports(lexSource(source))) {
      if (specifier.startsWith('.')) {
        const target = posix.join(posix.dirname(path), specifier.split(/[?#]/, 1)[0]);
        if (!packed.has(target)) {
          findings.push({
            item: 'RUNTIME',
            path,
            line,
            message: `Local import ${specifier} is missing from the archive (${target}).`,
          });
        }
        continue;
      }
      if (isBuiltin(specifier) || specifier.startsWith('#')) continue;
      const name = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
      if (name !== pkg.name && !Object.hasOwn(available, name)) {
        const problem = Object.hasOwn(development, name) ? 'only a devDependency' : 'undeclared';
        findings.push({
          item: 'RUNTIME',
          path,
          line,
          message: `Shipped code imports ${specifier}, but ${name} is ${problem}.`,
        });
      }
    }
  }
  return findings;
}
