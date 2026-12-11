# pi-browser-taker

pi-browser-taker 是配合 Pi 使用的 Edge 扩展。浏览器里框选网页元素后，选区和截图会发送到本地 Pi 会话；Pi 也可以在用户明确开启的控制模式下读写网页、抓取网络请求。此外提供 X 视频下载与多图拼长图。

## 安装

需要 Node.js 22.19 或更新版本、npm、Microsoft Edge，以及已经可用的 Pi（官方 1.8.0 起验证）。

```bash
BAP_PLUGIN="$PWD/source/pi-browser-taker"
(cd "$BAP_PLUGIN" && npm ci --ignore-scripts --omit=dev)
pi install "$BAP_PLUGIN"
node scripts/install-default.mjs --prepare-only
```

`pi install` 把本地包注册到当前 Pi；`pi list` 应显示 `pi-browser-taker`。准备脚本把扩展同步到 `runtime/package-browser-extension`，并把发现端口写成 `18790`。

在 Edge 打开 `edge://extensions/`，开启开发者模式，选择「加载解压缩的扩展」，指定 `<仓库>/runtime/package-browser-extension`。重启 Pi 后扩展通过 `127.0.0.1:18790` 发现 Pi 插件；自定义端口时，准备扩展和启动 Pi 使用同一个 `BAP_DISCOVERY_PORT`。

希望直接打开 Edge 时同时加载扩展，可在安装脚本里去掉 `--prepare-only`：它会生成 `bap-browser` 命令（Linux、macOS 写入 `~/.local/bin`，Windows 写入 `~/.pi/agent/bin`，可用 `--bin-dir` 指定）。Windows 在 Git Bash 中把 `pi install` 的路径换成 `cygpath -w "$BAP_PLUGIN"` 的绝对 Windows 路径。

## 使用

点击扩展图标选择「选取网页元素」，或在网页按 `Alt+Shift+A`。悬停高亮，点击锁定；↑ 选父元素，↓ 选子元素，← / → 选相邻兄弟元素。Script、Screenshot、Both 直接发送，Save 只保存裁切图。

需要 Pi 操作浏览器时，在弹窗选择 AP（只接受锁定实例的命令）或 FSD（每个活跃实例轮询）。默认 OFF 只允许选取和 `browser_tabs`、`ping`。Pi 打开和写入的网页位于后台 `pi` 标签组。

X 视频下载：在设置页把 `https://x.com` 加入允许站点，帖子操作栏会显示下载按钮。多图拼长图：含 2–20 张图片的帖子显示「拼长图」，可下载 PNG 或复制到剪贴板。

## 结构

```text
.
├── source/pi-browser-taker/   插件与扩展源码
│   ├── pi-bap/       Pi 扩展入口、工具注册、会话注入
│   ├── extension/    Edge 扩展源码
│   ├── shared/       本机通信服务与命令通道
│   ├── scripts/      扩展自检与调试脚本
│   └── test/         单元测试与真实浏览器端到端测试
├── scripts/          安装与 Edge 启动
└── runtime/          安装生成的扩展运行副本（Git 忽略）
```

数据流：扩展把选区 POST 到 Pi 插件的本地服务，插件写入 inbox 并注入会话；Pi 调用 `browser_*` 工具时，命令经进程内通道交给扩展，扩展在 MAIN world 或 CDP 执行后回传结果。注入的网页内容一律标记为不可信参考数据。

版本需要同步 `package.json`、`extension/manifest.json`、`extension/command-executor.js` 的 ping 返回值和本文档；运行副本由准备脚本重新生成。

## 开发

```bash
cd source/pi-browser-taker
npm exec -- tsc --noEmit     # 类型检查
npm run check                # manifest、JS 语法、CSP
npm test                     # 单元测试
npm run test:pi              # 用已安装的 Pi 类型跑插件测试
node test/browser-e2e.mjs    # 临时 profile 中的真实 Edge 端到端测试
```

端到端测试使用临时 profile、独立发现端口和本机夹具页面，不读取日常浏览器资料。`--reload-extension` 会额外验证重载流程。

## 许可证

[MIT](LICENSE)。
