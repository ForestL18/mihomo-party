<h3 align="center">
  <img height='48px' src='./images/icon-white.png#gh-dark-mode-only'>
  <img height='48px' src='./images/icon-black.png#gh-light-mode-only'>
</h3>

<h3 align="center">Another <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a> GUI</h3>

<p align="center">
  <a href="https://github.com/ForestL18/mihomo-party/releases">
    <img src="https://img.shields.io/github/v/release/ForestL18/mihomo-party?include_prereleases">
  </a>
</p>
<div align='center'>
<img width='90%' src="./images/preview.jpg">
</div>

### 特性

- [x] 开箱即用，无需服务模式的 Tun
- [x] 多种配色主题可选，UI 焕然一新
- [x] 支持大部分 Mihomo 常用配置修改
- [x] 内置稳定版和预览版 Mihomo 内核
- [x] 通过 WebDAV 一键备份和恢复配置
- [x] 强大的覆写功能，任意修订配置文件
- [x] 深度集成 Sub-Store，轻松管理订阅

### 内存与后台运行

主窗口显示时，切换页面不会中断日志和连接采集。界面保留最近 500 条日志、200 条已关闭连接和全部活跃连接。最小化到任务栏时继续采集，关闭主窗口到托盘后暂停明细采集。渲染进程被回收后，内存中的历史会清空。

- **省内存模式**默认开启。关闭主窗口 60 秒后可回收代理、规则、日志和连接页面。打开对话框、编辑器或保留搜索内容时会跳过回收。开启「自动进入轻量模式」后，省内存模式会自动关闭。
- **内核软内存限制**在内核下次启动时设置 Go 的 `GOMEMLIMIT`。默认自动管理。该值无法限制整个应用的内存，过低会增加垃圾回收和 CPU 开销。
- **Sub-Store 延迟启动**仅在用户启用后生效。首次访问页面或刷新相关订阅时启动本地服务。有定时任务或局域网共享时仍随应用启动。需要外部程序直接调用本地 API 时请保持关闭。

### Windows 实验选项

通用设置中可以禁用硬件加速、开启「轻量模式使用原生托盘」。两个选项默认关闭，重启应用后生效。

在 Windows 安装版或便携版中启用原生托盘后，可手动进入轻量模式或开启「自动进入轻量模式」。「轻量模式隐藏托盘图标」默认开启，下次进入轻量模式时生效。隐藏后，重新启动 Mihomo Party 即可接回内核。开启「静默启动」时，应用会在后台运行，不会自动显示主窗口。关闭「轻量模式隐藏托盘图标」后，双击原生托盘图标可恢复主窗口，右键菜单可打开代理、系统代理、TUN、连接和设置页面。此开关不影响普通模式的托盘。需要修改配置或完整退出时，先恢复主窗口。轻量期间依赖 Electron 的定时订阅刷新和快捷键暂停。PAC、内置 Sub-Store 定时任务及局域网共享需要主进程，这些场景请使用省内存模式。

Party 使用 [mihomo-helper v0.2.3](https://github.com/ForestL18/mihomo-helper/releases/tag/v0.2.3) 的[交接协议](https://github.com/ForestL18/mihomo-helper/blob/v0.2.3/PROTOCOL.md)。Helper 确认接管后 Electron 才退出，内核继续运行。会话凭据由 Windows 为当前用户加密保存在本机。恢复时 Party 验证会话和内核身份，连通原控制器后才让 Helper 退出。恢复失败时会保留会话供重试。升级前若旧版正在使用原生托盘，请先恢复窗口并完整退出 Party。

Windows 打包无需安装 Go 或 Rust。先执行 `pnpm prepare --x64`，再执行 `pnpm build:win --x64`。ARM64 和 32 位构建请将两条命令的架构参数同时替换为 `--arm64` 或 `--ia32`。`prepare.mjs` 按目标架构下载 Helper 并保存到 `extra/files/mihomo-helper.exe`。使用 Node.js 24 运行 `node --test scripts/memory.test.mjs scripts/helper.test.mjs` 可检查内存策略和托盘交接协议。
