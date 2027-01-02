import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import ts from 'typescript';
import { getHostDescriptor, HOST_REGISTRY, isRegisteredHost, listRegisteredHosts } from '../../core/server/host-types.js';
import { chromeArgs } from './fixtures/chrome.js';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = read('../../.github/workflows/workstream.yml');
const allowed = [
  'name', 'displayName', 'description', 'logo', 'suggestedPrompts',
  'version', 'author', 'homepage', 'repository', 'disabled',
];

it('keeps the unused-code checks in the CI typecheck command', () => {
  for (const dir of ['.', '../core', '../ui']) {
    assert.equal(JSON.parse(read(dir + '/package.json')).scripts.typecheck, 'tsc --noEmit --noUnusedLocals --noUnusedParameters');
  }
});

it('registers complete host descriptors with distinct IDs and project profiles', () => {
  const fields = [
    'id', 'displayName', 'brand', 'profilesFile', 'nativeProvider', 'workspaceMode', 'uiTier', 'wakeupMode', 'installEntry',
  ].sort();
  const hosts = listRegisteredHosts();
  assert.deepEqual(hosts.map(h => h.id).sort(), ['antigravity', 'claude-code', 'codex', 'grok-bot']);
  assert.deepEqual(hosts.map(h => h.installEntry).sort(), [
    '.claude-plugin/plugin.json', 'codex/harness-workstream/plugin.json', 'grok-bot/plugin.json', 'plugin.json',
  ]);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'harness-workstream');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(new Set(hosts.map(h => h.id)).size, hosts.length);
  assert.equal(new Set(hosts.map(h => h.profilesFile)).size, hosts.length);
  for (const host of hosts) {
    assert.deepEqual(Object.keys(host).sort(), fields);
    for (const [key, value] of Object.entries(host)) {
      if (key === 'nativeProvider' && value === null) continue;
      assert.ok(typeof value === 'string' && value.trim(), host.id + '.' + key);
    }
    assert.ok(isRegisteredHost(host.id));
    assert.equal(getHostDescriptor(host.id), host);
    const { name, version } = JSON.parse(read(host.installEntry));
    assert.equal(name, pkg.name, host.installEntry);
    assert.equal(version, pkg.version, host.installEntry);
  }
  for (const id of [undefined, 'unknown', '__proto__', 'constructor']) {
    assert.equal(isRegisteredHost(id), false);
    assert.equal(getHostDescriptor(id), HOST_REGISTRY.antigravity);
  }
});

const shared = ['../core', '../ui', 'hooks'];
const generated = new Set([
  'codex/harness-workstream/runtime', 'grok-bot/runtime',
  '../core/dist', '../ui/dist', '../core/node_modules', '../ui/node_modules',
].map(dir => path.resolve(import.meta.dirname, '..', dir)));

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '.tmp') continue;
      if (!generated.has(path.resolve(file))) yield* sources(file);
    } else if (/\.[cm]?[jt]sx?$/.test(file)) {
      yield file;
    }
  }
}

it('does not scan temporary test fixtures during parallel runs', () => {
  const files = [...sources(import.meta.dirname)];
  assert.ok(!files.some(file => path.relative(import.meta.dirname, file).split(path.sep).includes('.tmp')));
});

it('requires mock keychain and basic password storage for headless Chrome probes', () => {
  const args = chromeArgs(path.resolve('probe.html'));
  for (const flag of ['--headless=new', '--use-mock-keychain', '--password-store=basic']) {
    assert.ok(args.includes(flag), `Missing Chrome flag: ${flag}`);
  }
  for (const file of sources(import.meta.dirname)) {
    if (file === import.meta.filename || file === path.join(import.meta.dirname, 'fixtures/chrome.ts')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), /process\.env\.CHROME_BIN|--headless\b/,
      `${file}: use fixtures/chrome.ts for headless probes`);
  }
});

it('keeps host selection in the registry and prevents new host branches in shared code', () => {
  const ids = listRegisteredHosts().map(h => h.id).join('|');
  const literal = `['"](?:${ids})['"]`;
  const branch = new RegExp(`(?:[!=]==?|case)\\s*${literal}|${literal}\\s*[!=]==?`, 'g');
  // Existing protocol and legacy-provider checks outside the registry migration.
  const existing: Record<string, string[]> = {
    '../core/server/types.ts': ["=== 'antigravity'"],
  };
  for (const dir of shared) {
    for (const file of sources(dir)) {
      const allowed = existing[file] ?? [];
      for (const check of read(file).match(branch) ?? []) {
        const index = allowed.indexOf(check);
        assert.ok(index >= 0, file + ' adds a host branch ' + check);
        allowed.splice(index, 1);
      }
    }
  }
});

it('仓库根不注册会被其他宿主自动加载的配置', () => {
  for (const file of ['.mcp.json', 'hooks/hooks.json']) {
    assert.ok(!existsSync(new URL('../' + file, import.meta.url)), file);
    assert.ok(!existsSync(new URL('../../../' + file, import.meta.url)), 'Monorepo 根目录 ' + file);
  }
});

it('四个宿主及共享模块不得导入其他宿主的实现或类型', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const hosts = new Set<string>(Object.keys(HOST_REGISTRY));
  const entries = readdirSync(root).filter(dir => hosts.has(dir));
  for (const owner of [...entries, ...shared, 'scripts', 'mcp-server.mjs']) {
    const entry = path.join(root, owner);
    for (const file of owner === 'mcp-server.mjs' ? [entry] : sources(entry)) {
      for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
        const target = fileName.startsWith('.') || path.isAbsolute(fileName)
          ? path.relative(root, path.resolve(path.dirname(file), fileName))
          : fileName.replace(/^harness-workstream\//, '');
        const host = target === 'mcp-server.mjs' ? 'antigravity' : target.split(path.sep)[0];
        assert.ok(!hosts.has(host) || host === owner, file + ' 导入了 ' + fileName);
      }
    }
  }
});

for (const runtime of [false, true]) {
  it('isolates the native sidebar ' + (runtime ? 'after type erasure' : 'including type imports'), () => {
    const root = path.resolve(import.meta.dirname, '..');
    const sidebar = path.join(root, 'claude-code/sidebar');
    const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
    const seen = new Set<string>();
    function visit(file: string) {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, 'utf8');
      const code = runtime ? ts.transpileModule(source, { compilerOptions: options }).outputText : source;
      assert.doesNotMatch(code, /\b(?:import|require)\s*\(|\b(?:set|clear)(?:Timeout|Interval|Immediate)\b|\bprocess\.(?:env|cwd|platform)\b/, file);
      for (const { fileName } of ts.preProcessFile(code).importedFiles) {
        assert.match(fileName, /^\.\.?\//, file + ' imports ' + fileName);
        const target = ts.resolveModuleName(fileName, file, options, ts.sys).resolvedModule;
        assert.ok(target, file + ' cannot resolve ' + fileName);
        const relative = path.relative(path.dirname(root), target.resolvedFileName);
        assert.match(relative, /^(?:hosts\/claude-code\/sidebar|ui|core\/server)\/.*\.ts$/, relative);
        assert.ok(!['ui/i18n/index.ts', 'core/server/data-dir.ts'].includes(relative), relative);
        visit(target.resolvedFileName);
      }
    }
    visit(path.join(sidebar, 'register.ts'));
    assert.ok(seen.has(path.join(root, '../core/server/host-types.ts')));
    if (!runtime) {
      for (const file of readdirSync(sidebar, { recursive: true, encoding: 'utf8' })) {
        if (/\.tsx?$/.test(file)) visit(path.join(sidebar, file));
      }
      visit(path.join(root, '../ui/utils/delegation-mode.ts'));
      visit(path.join(root, '../ui/utils/worker-roles.ts'));
    }
  });
}

it('allows only documented plugin.json top-level fields locally and in CI', () => {
  const unknown = (manifest: object) => Object.keys(manifest).filter(key => !allowed.includes(key));
  const manifest = JSON.parse(read('plugin.json'));
  assert.deepEqual(unknown(manifest), []);
  assert.deepEqual(unknown({ ...manifest, unsupported: true }), ['unsupported']);
  const keys = workflow.match(/const allowed = new Set\(\[([^\]]+)\]\)/)?.[1] ?? '';
  assert.deepEqual(keys.match(/\w+/g)?.sort(), [...allowed].sort());
});

it('pins every CI action to a full commit SHA', () => {
  const workflows = [workflow, read('../../.github/workflows/ci.yml')].join('\n');
  const actions = [...workflows.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)];
  assert.ok(actions.length > 0);
  for (const [, action] of actions) assert.match(action, /^[^@]+@[0-9a-f]{40}$/);
});

it('allows only private, trusted events to use configured runner labels', () => {
  const trusted = "github.event.repository.private && (github.event_name != 'pull_request' || " +
    "github.event.pull_request.head.repo.full_name == github.repository)";
  const labels = 'vars.WORKSTREAM_CI_RUNNER_LABELS';
  const route = "${{ fromJSON((" + trusted + " && " + labels + " != '') && " +
    labels + " || '[\"ubuntu-latest\"]') }}";
  // Allow only the repository variable and the hosted fallback, including on new jobs.
  const routes = [...workflow.matchAll(/^\s*runs-on:\s*(.+)$/gm)].map(match => match[1]);
  assert.deepEqual(routes, [route]);
  const profile = read('docs/workflow-profile.md');
  assert.ok(profile.includes(labels.slice('vars.'.length)));
  for (const source of [workflow, profile]) {
    assert.doesNotMatch(source, /\b[\w.-]+-ci\b/i);
  }
});

it('limits permissions, cancels superseded PR runs and bounds job duration', () => {
  assert.match(workflow, /^permissions:\n  contents: read\n\n/m);
  assert.ok(workflow.includes('concurrency:\n  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}\n  cancel-in-progress: true'));
  assert.match(workflow, /^    timeout-minutes: 20$/m);
});

it('runs all gates in order for manual runs, main PRs and pushes including docs', () => {
  assert.match(workflow, /^on:\n  pull_request:\n    branches: \[main\]\n  push:\n    branches: \[main\]$/m);
  assert.match(workflow, /^  workflow_dispatch:$/m);
  assert.doesNotMatch(workflow, /^\s*(?:paths(?:-ignore)?|continue-on-error|if):/m);

  // Check executable lines, so a step name or comment cannot stand in for a gate.
  const commands = workflow.split('\n').map(line => line.trim().replace(/^(?:- )?run: /, ''));
  let previous = -1;
  for (const command of [
    'pnpm install --frozen-lockfile', 'pnpm typecheck:workstream', 'pnpm build:workstream',
    'for candidate in "${CHROME_BIN:-}" "$(command -v google-chrome || true)" "$RUNNER_TOOL_CACHE"/setup-chrome/chrome/*/x64/chrome; do',
    'echo "CHROME_BIN=$candidate" >> "$GITHUB_ENV"', 'exit 0',
    'npx --yes @puppeteer/browsers@2.10.10 install chrome@stable --path "$RUNNER_TEMP/browser"',
    'echo "CHROME_BIN=${chrome[0]}" >> "$GITHUB_ENV"',
    'if [[ -z "$(fc-list :lang=zh-cn family)" ]]; then',
    'echo "XDG_DATA_HOME=$XDG_DATA_HOME" >> "$GITHUB_ENV"',
    'test -x "$CHROME_BIN"', 'pnpm test:workstream',
    "const manifest = require('./packages/hosts/plugin.json');",
    "assert.deepEqual(fs.readdirSync('packages/ui/dist'), ['index.html']);",
    "const file = fs.lstatSync('packages/ui/dist/index.html');",
    'assert.ok(file.isFile() && file.size > 0 && file.size < 1024 * 1024);',
  ]) {
    const index = commands.indexOf(command);
    assert.ok(index > previous, 'Missing or out-of-order gate: ' + command);
    previous = index;
  }
});
