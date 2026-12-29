# Notify Bridge 维护说明

[返回首页](../README.zh-CN.md) · [Back to home](../README.md)

本页供维护者和参与测试的用户使用。以下命令都在源码仓库中运行，插件包不含脚本和测试。

- [文档与链接](#文档与链接)
- [校验与打包](#校验与打包)
- [测试](#测试)
- [构建控制工具](#构建控制工具)
- [重新生成展示图片](#重新生成展示图片)
- [验收清单](#验收清单)
- [版本变化](#版本变化)

## 文档与链接

`README.md` 和 `README.zh-CN.md` 是内容对应的双语首页，`docs/guide.md` 和 `docs/guide.zh-CN.md` 是对应的完整指南。修改时请同步更新。

- 随包文档之间使用相对链接，在主分支、迭代分支和解压后的插件包中都指向同一版本的文件。
- `cli/README.md` 会单独放入控制工具包，`RELEASE_NOTES.md` 用于 GitHub 发布页。两者引用仓库文件时使用带标签的完整网址。
- 所有带标签的仓库链接须使用同一个标签，0.14.1 使用 `v0.14.1`。标签创建并上传附件后，这些网址才能打开。
- 插件显示名称固定为 `Notify Bridge for Orca`。Orca 插件目录不接受以单词 Orca 开头或含有 Official Orca 的名称，不区分大小写，打包脚本会检查。
- 展示图片的标题、说明和替代文字一律使用英文，两份首页保持一致，不描述具体布局或配色。
- 新版本发布后再同步到 `main`。

打包脚本会检查相对链接、标题锚点、标签和附件名称，不联网。

## 校验与打包

需要 Python 3 和 Git，不联网，也不修改仓库。内容取自已提交的 Git 树，未提交的改动不会进入候选包，请先提交再校验。

脚本的版本参数只接受 `X.Y.Z`，这里使用 `0.14.1`，对应的 GitHub 标签为 `v0.14.1`。脚本不会创建标签或发布。

```bash
# 只校验版本、许可、权限、文件类型、引用和文档链接
npm run release:check -- --ref HEAD --version 0.14.1 --base v0.14.0

# 校验后生成两个 ZIP
npm run release:build -- --ref HEAD --version 0.14.1 --base v0.14.0 \
  --exe /仓库外/orca-notify.exe --out /仓库外/输出目录
```

`--base` 用于确认第三方许可与基线逐字节相同，这里使用上一个正式版的标签 `v0.14.0`，本机仓库中须已有该标签。`--ref` 也接受标签或树 ID。输出目录会得到以下文件，已有内容不同的同名文件时停止，不覆盖。

- `orca-notify-bridge-0.14.1.zip`，插件运行所需的文件、双语文档、插件图标和展示图片，根部即为 `orca-plugin.json`。
- `orca-notify-0.9.0-windows-x64.zip`，独立控制工具、说明、项目许可和第三方许可。只接受 SHA256 与原版一致的 exe。
- `MANIFEST.json`，Git 树 ID 和包内每个文件的 SHA256。
- `SHA256SUMS`，以上三个文件的校验值，可用 `sha256sum -c SHA256SUMS` 核对。

相同的 Git 树和 exe 会生成逐字节相同的结果。

`images/` 只存放清单声明的 PNG，图片总计不超过 8 MiB：

- 顶层 `icon` 固定为 `images/icon.png`，按 512×512 生成，不超过 256 KiB。
- `cover` 和 `screenshots` 共四张英文展示图片，均为 1600×1000。封面不超过 1 MiB，每张截图不超过 1.5 MiB。

缺少声明的图片、`images/` 中有其他文件，或图片的格式、尺寸、体积不符时，校验不通过。根目录的 `icon.svg` 只用于生成图片，不进入插件包。

## 更新配对客户端

`src/orca-pairing.mjs` 打包了 Orca 的 E2EE 客户端握手和 TweetNaCl.js。源码和许可信息在文件开头，运行插件无需安装依赖。更新协议前核对上游变更和许可，在独立目录中执行以下操作并检查生成文件的差异。不要提交配对链接、设备令牌或工具目录。

```bash
git clone https://github.com/stablyai/orca.git ../orca-source
git -C ../orca-source checkout 110fced48ef0f76cd26c84dee6c302b863ac9751
npm install --prefix ../pairing-tools --ignore-scripts --no-audit --no-fund esbuild@0.25.12 tweetnacl@1.0.3
node scripts/build-orca-pairing.mjs ../orca-source ../pairing-tools
```

## 测试

`npm test` 需要 Node.js 22 或更新版本，打包测试另需 Python 3 和 Git，无需安装 npm 依赖。未设置下面两个环境变量时跳过浏览器用例。修改 `panel/` 后，可用已有的 playwright-core 和 Chromium 系浏览器运行交互测试，全程不联网。

```bash
PLAYWRIGHT_CORE=/绝对路径/playwright-core CHROME_BIN=/usr/bin/google-chrome \
  node --test test/panel.browser.mjs test/diagnostics.browser.mjs test/rules.browser.mjs \
  test/services.browser.mjs test/delivery.browser.mjs test/preferences.browser.mjs \
  test/guide.browser.mjs test/i18n.browser.mjs
```

自动化测试使用虚构数据和模拟的系统工具，不能代替实机验收。

## 构建控制工具

一般用户使用独立工具包即可，无需安装 Go。运行 `sh cli/build.sh /仓库外的已有目录`，使用 Go 交叉编译 Windows x64 工具，仓库内不保存 exe。自行构建的文件可能与原版 SHA256 不同，此时插件不会运行它。分发时请保留 `bin/` 下的第三方许可证。

在 `cli/` 下运行 `go test ./...`。在 Windows 测试账户中请先关闭本机控制，测试会临时创建同名管道。可用 `GOOS=windows GOARCH=amd64 go vet ./...` 静态检查 Windows 实现。

## 重新生成展示图片

修改 `icon.svg` 或面板后，用已有的 playwright-core 和 Chrome 重新生成插件图标、封面与三张截图，并将更新后的图片一并提交。展示图片使用英文界面，无需中文字体。通知示例含 emoji，仍需安装彩色 emoji 字体，推荐 Noto Color Emoji。

```bash
PLAYWRIGHT_CORE=/绝对路径/playwright-core CHROME_BIN=/usr/bin/google-chrome \
  node scripts/render_gallery.mjs
```

脚本打开真实的 `panel/index.html`，使用固定时间、内存中的模拟设置和保留域名 `notify.example.test`，不联网，也不发送通知。页面报错、内容缺失或图片超出限制时停止，不写入图片。更换 Chrome 或字体版本后，文字边缘可能略有差异。

脚本不会更新面板中的图标。更换图案时，还需手动同步以下两处，保持图形一致，再重新生成图片：

- `panel/index.html` 页头内联的 SVG。
- 清单 `contributes.panels[0].icon` 中内联的单色图标。它是一个 JSON 对象，`path` 为 SVG 路径数据，`mode` 为 `fill`，`viewBox` 为 `0 0 24 24`，不引用外部文件。

状态栏继续使用 Orca 内置的 `bell` 图标，无需同步。

## 验收清单

本清单是实机回归的空白模板，不记录测试结果。请按手边已有的平台和通知渠道选测，无需全部具备，未测的项目留空即可。

「发送测试通知」使用模拟内容。服务地址和密钥由你在自己的侧栏中填写，反馈时无需提供。请记录系统、Orca 版本和所用服务，勿公开地址、密钥或通知内容。

- [ ] 从 ZIP 安装并启用，诊断信息中的版本为 `0.14.1`。
- [ ] 新建配置并保存，重启 Orca 后设置仍然保留。
- [ ] 首次使用时显示四步引导，可跳过和重新打开，重启后保留已确认的测试进度。
- [ ] 已保存过服务的旧用户升级后不自动显示引导，可从「概览」页底部打开，原有设置不变。
- [ ] 引导不自动发送、开启总开关或修改策略，点击「已收到真实通知」后才完成。
- [ ] 每次保存目标都会关闭总开关，并清除之前的测试确认。
- [ ] 总开关关闭、临时静音、免打扰或选择「永远不发送」时，手动测试仍会联网发送一条模拟消息。
- [ ] 用默认策略和「永远发送」各收到一次真实通知。
- [ ] 「跟随 Orca」时，简体和繁体中文都显示简体中文，其他语言显示英文。
- [ ] 「跟随 Orca」时，首次打开侧栏前的通知为英文。同步后重启 Orca，不打开侧栏也沿用上一次的中文或英文。
- [ ] 切换 Orca 语言并重新载入面板后，面板和内置通知随之更新。
- [ ] 手动选择语言后，面板和内置通知随之改变，用户原文和自定义模板不变，重启后仍为所选语言。
- [ ] 从 Discord、Slack 和企业微信中选择手边已有的渠道，发送测试通知并在接收端确认，填错地址时提示具体原因。
- [ ] 有飞书、Lark 或企业微信官方机器人时，机器人拒绝消息后显示「业务失败」。
- [ ] 跨午夜的免打扰时段内不发送真实通知，结束后恢复且不补发。
- [ ] 三种规则预设，以及工作区和 Agent 的「只通知」「不通知」均按预期生效。
- [ ] 在手边的 Windows、macOS 或 Linux X11 设备上，两种不活跃策略按时发送，恢复操作后取消。
- [ ] 有 GNOME Wayland 环境时，「操作系统不活跃时发送」可用。
- [ ] 遇到不支持的环境或缺少工具时，侧栏说明原因，且不发送。
- [ ] 发送失败后可在 5 分钟内确认重发，过期、更改设置或重启插件后不能重发。
- [ ] 自动重试默认关闭，未确认时不能开启。暂时失败时只重试一次，两次幂等键相同，更换服务后关闭。
- [ ] 偏好导出不含[指南列出的排除项](guide.zh-CN.md#导出与导入偏好)，导入前显示差异，导入后总开关和服务不变。
- [ ] 有 Windows 设备时，回归原有功能，包括回复读取、Orca Bot 静音、临时静音和本机控制。

## 版本变化

### 0.14.1

- 显示名称改为 Notify Bridge for Orca，符合 Orca 插件目录的命名规则。
- 打包脚本新增保留名称检查。

插件 ID、设置、功能、权限和控制工具没有改变。

### 0.14.0

- preview.3 新增四步引导，语言默认跟随 Orca，并提供双语首页和指南。
- preview.2 更新通知示例和展示图片。
- 新增免打扰与过滤，包括定时免打扰、规则预设、工作区过滤和 Agent 过滤，默认全部关闭。
- 新增 Discord、Slack 和企业微信群机器人预设，保存失败时指出具体原因。
- 可识别飞书、Lark 和企业微信官方机器人的业务错误。
- 新增手动重发和自动重试，自动重试默认关闭。
- 两种不活跃策略新增 macOS 和 Linux 支持。
- 可导出与导入非敏感偏好。
- 面板和内置通知支持英文。

插件 ID、最低 Orca 版本、权限和控制工具没有改变。

### 0.13.0

- 控制工具改为独立的 Windows x64 附件。插件不下载、安装或卸载它，只检测固定位置的工具并核对 SHA256。已安装的 0.9.0 原版可继续使用。
- 保存服务前列出将外发的内容，保存后可发送模拟测试。
- Apprise 标签可以修改或清空，默认仍为 `mobile`。
- 新增脱敏诊断，最多保留最近 20 条，只存在内存中。
- 内置样式可改用电脑本地时间，模板新增 `{{localTime}}`。
- 项目自有代码采用 MIT 许可。

### 0.12.0

- Orca Bot 的三类通知可以分别静音，并说明当前实际效果。
- 升级后保留已保存的 Worker 静音，新增两项默认关闭。
- 详细规则和隐私说明移到各页的「帮助」。
