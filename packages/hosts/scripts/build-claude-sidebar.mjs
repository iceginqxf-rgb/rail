import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Claude resolves every mod import inside the plugin. Mirror only the reachable
// TypeScript files, preserving relative imports and the original register calls.
const packages = fileURLToPath(new URL('../../', import.meta.url));
const output = path.join(packages, 'hosts/claude-code/dist');
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext };
const seen = new Set();

function visit(file) {
  if (seen.has(file)) return;
  const relative = path.relative(packages, file);
  if (!/^(hosts\/claude-code\/sidebar|core\/server|ui)\/.*\.ts$/.test(relative)) {
    throw new Error(`Unexpected sidebar source: ${relative}`);
  }
  seen.add(file);
  const source = fs.readFileSync(file, 'utf8');
  for (const { fileName } of ts.preProcessFile(source).importedFiles) {
    const target = ts.resolveModuleName(fileName, file, options, ts.sys).resolvedModule;
    if (!target || !/^\.\.?\//.test(fileName)) throw new Error(`${relative} cannot import ${fileName}`);
    visit(target.resolvedFileName);
  }
  const dest = path.join(output, relative);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, source);
}

fs.rmSync(output, { recursive: true, force: true });
visit(path.join(packages, 'hosts/claude-code/sidebar/register.ts'));
// The Client surface in kit.ts references this module by name.
visit(path.join(packages, 'hosts/claude-code/sidebar/backdrop.ts'));
console.log(`Claude Code sidebar: ${seen.size} files`);
