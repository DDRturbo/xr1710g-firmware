# XR1710G 离线签名本地扩展接口规范（v1）

本文档定义 **XR1710G 干净底座固件** 与设备所有者后续独立安装的**可选离线签名本地扩展模块**之间的稳定接口边界。

底座固件本身对具体扩展的业务功能保持完全中立：只负责提供可验证的离线装卸能力、标准的 UI/API 动态挂载槽、系统协同钩子以及安全互斥保护。

---

## 1. 底座 ABI 与平台稳定性约定

可选扩展依赖稳定的内核与基础运行环境。除非明确升级大版本，否则需保持以下基线不变：

1. **目标平台与架构**：`airoha/an7581`，板型 `gemtek,xr1710g-ubi`，架构 `aarch64_cortex-a53`。
2. **内核与标准 Linux 网络基础能力**（已在 `configs/xr1710g-base.config` 中启用）：
   - Linux `6.18.64`（锁定在 `locks/upstream-lock.json`）
   - Cgroups 资源隔离（`CONFIG_KERNEL_CGROUPS`、`CONFIG_KERNEL_CGROUP_PIDS`、`CONFIG_KERNEL_MEMCG`）
   - 标准 nftables / 路由 / 虚拟网卡与 DNS 组件：`firewall4`、`nftables-json`、`kmod-nft-socket`、`kmod-nft-tproxy`、`kmod-nft-bridge`、`kmod-nft-nat`、`kmod-nf-nat`、`kmod-tun`、`kmod-veth`、`dnsmasq-full`
3. **信任公钥根**：
   - 底座固件验签公钥：`/etc/xr1710g/trust/firmware-release.pub`（`trust/firmware-release.pub`）
   - 扩展模块验签公钥：`/etc/xr1710g/trust/extension-release.pub`（`trust/extension-release.pub`，Ed25519 公钥指纹 `efc2d1da928f2d3d`）。
   - 未经所有者要求，**不得替换或删除** `extension-release.pub`。底座镜像中的 `/etc/apk/keys/` 默认保持为空；扩展验签时必须在仅 root 可访问（`0700`）的临时密钥目录中完成离线校验。

---

## 2. 扩展包验签与安装/卸载生命周期接口

### 2.1 离线验签流程
扩展安装入口（有线 `lan2` SSH 命令行和/或已鉴权的网页上传入口）必须按顺序执行：
1. **板型与内核 KABI 核对**：校验 `/tmp/sysinfo/board_name == gemtek,xr1710g-ubi`，并核对扩展包声明的 `kernel` KABI 与本机 `/lib/apk/db/installed` 一致。
2. **双重签名校验**：
   - 使用 `/usr/bin/usign -V -q -p /etc/xr1710g/trust/extension-release.pub` 校验扩展包清单与签名文件（如 `extension-files.sha256` + `.sig`）；
   - 核对 `.apk` 与随包公钥 `apk.pem.pub` 的 SHA-256，并在临时 `0700` 密钥目录下用原生 `apk verify` 验签，通过后才执行离线安装。
3. **Mesh 角色互斥**：若路由器当前处于 **XRMesh 叶节点模式**（`/etc/xrmesh/role == node`），拒绝安装网关级扩展。
4. **并发锁保护**：安装与卸载期间必须持有 `/etc/xrmesh-switch` 排他锁，防止与角色切换或底座固件升级并发竞争。

### 2.2 标准目录与状态标记约定
底座固件仅通过以下 root 独占（`0:0`，不可被组或其他用户写入）路径识别扩展状态：

| 路径 | 权限要求 | 用途 |
| --- | --- | --- |
| `/etc/xr1710g/trust/extension-release.pub` | `0:0`, `0644` | 离线扩展模块验签用的 `usign` 公钥 |
| `/usr/libexec/xr1710g-modules/` | `0:0`, `0755` | 扩展管理与协同钩子目录（如 `extension-manage`、可选 `on-dns-refresh`） |
| `/usr/libexec/xr1710g-modules/extension-installed` | `0:0`, `0644` | 扩展安装完成后写入的存在标记，卸载时清除 |
| `/etc/xr1710g/extension-active` | `0:0`, `0600` | 扩展启用运行时策略时的激活标记 |
| `/etc/xr1710g/extension.d/<id>.json` | `0:0`, `0644` | 扩展描述清单（`id`、`version`、`name`、`apk`、`ubus_objects`、`api_routes`、`uploads`、`reserved_ports`） |
| `/usr/share/xr1710g/ext/menu-zh.json` | `0:0`, `0644` | 可选的 SSH 控制台扩展菜单描述（由 `extension.uc` 校验） |
| `/www-xr/assets/ext/manifest.json` | `0:0`, `0644` | 可选的 Web 前端扩展清单（由 `extensions.js` 动态加载） |

### 2.3 底座 `ubus` 状态服务（`xr1710g.extension`）
由 `/usr/libexec/rpcd/xr1710g.extension` 提供：
- `ubus call xr1710g.extension status '{}'` 返回：
  ```json
  {
    "ok": true,
    "contract_version": 1,
    "board": "gemtek,xr1710g-ubi",
    "kabi": "6.18.64~...",
    "installed": false,
    "extensions": [],
    "trust_key": "/etc/xr1710g/trust/extension-release.pub"
  }
  ```
- 建议后续在底座中补全通用的命令行与 RPC 装卸入口（如 `xr1710g-ext-install`、`xr1710g-ext-uninstall`），严格按第 2.1 节验签并维护 `/etc/xr1710g/extension.d/`。

---

## 3. Web UI 前端动态挂载槽

Web UI（`feeds/xr1710g/xr1710g-web-ui`）已内置加载器 `assets/extensions.js`，需保持并完善以下约定：

1. **未安装时完全零痕迹**：
   - 仅当 `/www-xr/assets/ext/manifest.json` 与 `/usr/libexec/xr1710g-modules/extension-installed` 同时为合法的 root 文件时，`POST /api/manage/web/status` 才返回 `extension_available: true`。
   - 当 `extension_available !== true` 时，前端**不得请求** `/assets/ext/manifest.json`，不渲染扩展菜单或卡片，且控制台与网络面板零报错。
2. **动态模块清单（`/www-xr/assets/ext/manifest.json`）**：
   - 通过同源 ES Module 动态 `import()` 加载入口脚本（例如 `entry: "/assets/ext/module.js"`，也可写裸文件名 `"module.js"`）。入口必须解析到同源 `/assets/ext/` 目录下的单个 `[a-z][a-z0-9-]*.js` 文件（不允许子目录、`..`、查询串或其他来源）；清单只允许 `entry`、`version`（固定为 `1`）以及可选的 `id`、`name` 字段。
   - 支持导出以下可选 UI 挂载点：
     - `navLabel(lang)` / `renderPage(root, ctx)` — 独立侧边栏页面（`#extension`）。
     - `overviewCard(ctx)` — 注入到网络地图/概览页的状态卡片。
     - `clientControls(ctx)` — 注入到终端设备列表的按设备操作列/按钮。
     - `ipv6Note(ctx)` — 在 WAN/IPv6 设置页显示的提示条。
     - `speedNote(ctx)` — 在网络诊断/测速页显示的提示条。
     - `roleWarning(ctx)` — 尝试切换为 XRMesh 叶节点时显示的互斥警告。
   - 所有挂载点均为可选；`navLabel` 缺失时回退到 `pageTitle()[0]`。`clientControls(ctx)` 返回 `{ title, cell(device), savedDevices(), attach(host, redraw) }`，每个成员单独隔离。提示类钩子返回文本（按纯文本显示，绝不作为 HTML）或 DOM 节点。
3. **异常隔离**：即使扩展前端脚本抛错或加载失败，也必须捕获隔离，绝不影响路由器核心页面正常使用（`assets/extensions.js` 的 `wrapExtension()` 对每个钩子做 try/catch，同步抛错与异步 reject 都只得到“无内容”）。

---

## 4. Web API 网关动态转发槽（`/api/manage/ext/*`）

HTTPS API 网关（`http.uc`）应为已安装扩展提供**声明式、通用的透传槽**，底座不写死任何具体扩展业务逻辑：

1. **统一安全基线**：所有扩展 API 自动继承底座 HTTPS `:443` 同源限制、会话 Cookie（`__Host-xr`）、CSRF 令牌（`X-CSRF-Token`）与 `rpcd` 权限校验（`session.access`）。
2. **声明式路由与上传注册**：
   - 扩展在 root 独占的 `/etc/xr1710g/extension.d/<id>.json` 中声明自身允许的路由、参数结构、目标 `ubus` 对象及二进制上传项（同时提供对应的 `/usr/share/rpcd/acl.d/*.json`）。
   - 底座 `http.uc` 读取合法清单后，将 `/api/manage/ext/<id>/<action>` 及已注册的上传路径校验鉴权后转发到声明的 `ubus` 对象。
   - 描述清单字段（底座 `http.uc` 按此校验，任何一项不符则该扩展路由一律 404）：
     ```json
     {
       "id": "demo", "version": "1.0.0", "name": "Demo", "apk": "demo-1.0.0.apk",
       "ubus_objects": ["xr1710g.ext.demo"],
       "api_routes": {
         "status": { "object": "xr1710g.ext.demo", "method": "status", "concurrent": true },
         "set":    { "object": "xr1710g.ext.demo", "method": "set", "args": { "enabled": true, "note?": "" } }
       },
       "uploads": { "package": { "object": "xr1710g.ext.demo", "method": "stage", "max_bytes": 1048576 } },
       "reserved_ports": [8443]
     }
     ```
     - 文件名 `<id>.json` 与 `id` 一致，`id` 为 `[a-z][a-z0-9_-]{0,31}`；动作名/上传槽名为 `[a-z][a-z0-9_]{0,31}`，二者不得同名。
     - `ubus_objects` 只能是扩展自己的命名空间 `xr1710g.ext.<id>` 或 `xr1710g.ext.<id>.<name>`，路由只能转发到其中列出的对象，因而无法借扩展路由调用底座对象。
     - `args` 可选：给出时请求参数必须逐键匹配（键名以 `?` 结尾表示可选，值的类型按示例值核对）；未给出时只做 NUL/`ubus_rpc_session` 安全检查。`concurrent: true` 表示只读查询，不排队等待写锁。
     - 上传槽：`POST /api/manage/ext/<id>/<slot>`，`Content-Type: application/octet-stream`、`X-Content-SHA256` 必填，大小不超过 `max_bytes`（上限 64 MiB）；文件落在 `/tmp/xr1710g-import/ext-<id>-<slot>`，底座以 `{file, sha256}` 调用声明的方法，调用结束后删除该文件。
     - 仅当 `/usr/libexec/xr1710g-modules/extension-installed` 为 root 属主、组/其他不可写的普通文件时扩展路由才生效。
   - **ACL**：扩展自带的 `/usr/share/rpcd/acl.d/*.json` 必须把权限放在名为 `xr1710g-ext-<id>` 的 ACL 组里；底座 `rpcd` 的 `admin` 登录已授权 `xr1710g-ext-*`（读/写），安装扩展后重新登录即可获得该组权限。底座照常用 `session.access` 校验每次调用。
   - `reserved_ports`：底座 SSH 端口设置会拒绝把 SSH **改到**这些端口（底座自身只保留 53、443、9443）；读取设备上已有的 SSH 配置时不按扩展端口校验，因此安装扩展后 SSH 设置页与管理规则检查不会被锁死。
3. **非阻塞并发要求**：
   - **严禁在等待 `ubus` 调用期间持有全局 `/var/run/xr1710g-web` 会话排他锁**。该锁只用于短暂的会话文件读写，进入 `ubus` 转发前必须释放。

---

## 5. 系统协同钩子（防火墙、转发加速、DNS）

1. **防火墙（`fw4` / `nftables`）**：
   - 底座保留 `management.nft`（`bridge xr1710g_management` 与 `inet xr1710g_management`）用于守护 `:22`/`:443` 管理访问边界。
   - `/sbin/fw4` 包装器在检测到 root 独占的 `/etc/xr1710g/extension-active` 存在时：阻止全表清空（`fw4 flush` 返回非零，避免误清扩展挂载的独立表）；若存在 root 独占、不可被组/其他写入的可执行文件 `/usr/libexec/xr1710g-modules/on-fw4`，则在其执行通过后再交由真实 `/usr/libexec/xr1710g-fw4` 处理（钩子失败时关闭转发并返回非零）。未激活扩展时直接透明透传。
   - 扩展可挂载独立的 `nftables` 表或 include 文件，卸载时须彻底清理。include 文件统一放在 `/etc/xr1710g/extension.d/<id>.nft`（与 `<id>.json` 同目录，均为 root 属主、组/其他不可写），以 `firewall` 的 `include`（`type nftables`，`position` 为 `ruleset-prepend` 或 `ruleset-append`）挂载；`xr1710g-rescue-config` 只放行这种形式，不会因此误拦“关闭 Web 管理”等检查。底座的 WAN 禁令（`22`、`443` 及改动后的 SSH 端口）始终保留在 `management.nft` 中。
2. **转发加速策略（`flow_offloading`）**：
   - 底座默认保持 `firewall.@defaults[0].flow_offloading='0'` 与 `flow_offloading_hw='0'`。
   - 若未来在 UI 开放转发加速开关，当 `/etc/xr1710g/extension-active` 存在时需禁止开启或先提示冲突。
3. **DNS 刷新钩子**：
   - 当底座时间/NTP 或网络配置变更需要通知下游 DNS 服务刷新时，若存在 root 独占的可执行文件 `/usr/libexec/xr1710g-modules/on-dns-refresh` 则自动调用：NTP/时间变更（`api-time.uc`），以及 WAN/WAN6 设置（含自定义 DNS）确认生效后（`t6-api-2/network.uc`，20 秒超时，输出丢弃，失败只记日志）。
4. **固件升级备份边界**：
   - 底座备份清单（`/lib/upgrade/keep.d/xr1710g`）不打包扩展运行时文件；扩展需在底座升级前独立卸载。

---

## 6. 强制安全互斥锁

1. **底座固件升级拦截（不可强制跳过，`rc=74`）**：
   - `/lib/upgrade/zz-xr1710g-extension.sh`（由 `validate_firmware_image` 加载）、`/usr/sbin/xr1710g-sysupgrade` 以及 `firmware.go`（`extension_blocks_upgrade`）在检测到 `/etc/xr1710g/extension-active`、`/usr/libexec/xr1710g-modules/extension-installed` 或 `/etc/xr1710g/extension.d/*.json` 任一存在时，**必须拦截底座升级**。
   - Web 后台（`system.js`）自动显示 `t('system.extensionBlock')`，引导用户先卸载扩展再升级底座。
   - `xr1710g-sysupgrade` 的退出码：`74` 只表示“已安装本地扩展”；`65` 签名/镜像校验失败，`75` 忙（另一升级或未确认的网络/组网更改），`77` 入口未授权（无有线 SSH 会话、网页交接票据无效），`70` 其他失败，`76` 结果未知。网页升级通过 `-W <票据>` 交接（票据由已鉴权的管理进程写入 root 专用 `0700` 目录 `/var/run/xr1710g-upgrade-handoff`，一次性，并绑定已校验镜像的 SHA-256），不经过 SSH 会话检查，其余检查（验签、板型、保护卷、扩展拦截）全部照常执行。
2. **XRMesh 叶节点互斥**：
   - `xrmesh-role`、`xrmesh-provision` 与 `fabric.uc` 在检测到任何本地扩展标记（含 `/etc/xr1710g/extension.d/` 下任何文件）时，禁止切换或运行于 **XRMesh 叶节点（`node`）** 模式。
