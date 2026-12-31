import { existsSync } from 'node:fs';

if (Object.hasOwn(process.env, 'WORKSTREAM_WORKER_ID')) process.exit(0);

if (!existsSync(new URL('../runtime/dist/server/index.js', import.meta.url))) {
  console.error('缺少 Workstream 运行文件，请在仓库根目录构建插件。Run "pnpm build:grok-bot"');
  process.exit(1);
}

process.env.WORKSTREAM_HOST = 'grok-bot';
process.env.WORKSTREAM_EXPOSE_APP_TOOLS ??= '0';
try {
  await import('../runtime/dist/server/index.js');
} finally {
  delete process.env.WORKSTREAM_HOST;
  delete process.env.WORKSTREAM_EXPOSE_APP_TOOLS;
}
