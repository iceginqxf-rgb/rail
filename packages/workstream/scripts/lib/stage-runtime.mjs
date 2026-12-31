import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

// pnpm 的虚拟仓库位于工作区根。独立检出时仍将查找范围限定在包内。
function dependencyRoot() {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir + path.sep;
    if (fs.existsSync(path.join(dir, '.git')) || dir === path.dirname(dir)) return root;
  }
}

export function stageRuntime(plugin, output, displayName, extraFiles = []) {
  const runtime = path.join(plugin, 'runtime');
  const out = output === undefined ? runtime : path.resolve(output);
  const { name, version } = manifest(root);
  const ui = 'dist/ui/index.html';
  if (fs.statSync(path.join(root, ui)).size >= 1024 * 1024) {
    throw new Error(`${displayName} 单文件 UI 必须小于 1 MiB`);
  }

  // 仅自动清理默认产物，避免误删 --out 指向的已有文件。
  if (out === runtime) fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  if (fs.readdirSync(out).length) throw new Error('--out 需要空目录');

  fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name, version, type: 'module' }, null, 2) + '\n');
  for (const file of ['dist/server', ui, ...extraFiles, 'scripts/watch-worker.mjs']) {
    fs.cpSync(path.join(root, file), path.join(out, file), { recursive: true, dereference: true });
  }

  // 从每个实际包的位置查找其依赖，兼容 pnpm 虚拟仓库以及禁止导出 package.json 的包。
  const boundary = dependencyRoot();
  const copied = new Map();
  function collect(parent, destination, dependency, optional = false) {
    const lookup = createRequire(path.join(parent, 'package.json')).resolve.paths(dependency);
    const source = lookup.filter(dir => dir.startsWith(boundary)).map(dir => path.join(dir, dependency))
      .find(dir => fs.existsSync(path.join(dir, 'package.json')));
    if (!source && optional) return;
    if (!source) throw new Error(`找不到 ${parent} 的依赖 ${dependency}`);
    const real = fs.realpathSync(source);

    // 同一版本只提升一次。不同版本（如 content-type）保留在使用者的 node_modules 中。
    const shared = path.join(out, 'node_modules', dependency);
    const target = copied.has(shared) && copied.get(shared) !== real
      ? path.join(destination, 'node_modules', dependency) : shared;
    if (copied.get(target) === real) return;
    copied.set(target, real);
    fs.cpSync(real, target, {
      recursive: true, dereference: true,
      filter: file => path.basename(file) !== 'node_modules',
    });

    const pkg = manifest(real);
    const required = new Set(Object.keys(pkg.dependencies ?? {}));
    for (const peer of Object.keys(pkg.peerDependencies ?? {})) {
      if (!pkg.peerDependenciesMeta?.[peer]?.optional) required.add(peer);
    }
    for (const child of required) collect(real, target, child);
    for (const child of Object.keys(pkg.optionalDependencies ?? {})) collect(real, target, child, true);
  }

  for (const dependency of ['@modelcontextprotocol/sdk', '@modelcontextprotocol/ext-apps', 'zod', 'smol-toml']) {
    collect(root, out, dependency);
  }
  console.log(`已打包 ${name}@${version}，共 ${copied.size} 个运行依赖，输出到 ${out}`);
}
