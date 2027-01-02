# Grok Bot 桌面版接入

在仓库根目录使用 Node.js 20 以上版本和 pnpm 执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build:grok-bot
node scripts/build-grok-bot-package.mjs --print-connector-json
```

1. 在 Grok Bot 的 **Connect apps → Add custom connector** 中选择 JSON 输入，粘贴最后一条命令生成的单服务 JSON。核对 `desktop`、`stdio` 和本机绝对路径。需要账户允许桌面 stdio。不要粘贴 `plugin.json` 或加入机密。
2. 在目标 Bot 的技能设置中添加 `workstream`，使用 [SKILL.md](skills/workstream/SKILL.md) 的内容。请在对话中明确要求使用 Workstream，并给出工作区根目录（单仓、多仓父目录或零仓库目录）的绝对路径。每个工作区可包含多个仓库和多个独立工作流。
3. 构建后的 `grok-bot/` 可整体复制，须保留 `runtime/`。移动后将 `args[0]` 改为新包内 `mcp/server.mjs` 的绝对路径，同时确认 `command` 指向本机 Node。单独打包运行目录可在已有构建后执行 `node scripts/build-grok-bot-package.mjs --out <空目录>`。

本阶段在对话中查看进度和复核结果。离线测试模拟桌面守护进程，实际账户的连接器授权、Shell 等待和 Page 对本地连接器的可见性及读写权限留待真机验证。
