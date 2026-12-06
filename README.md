# XR1710G 干净底座固件与 Web 管理后台

本项目是面向 **Brightspeed / Gemtek XR1710G** 的 OpenWrt 官方主线干净底座固件（`airoha/an7581`、`gemtek_xr1710g-ubi`、Linux `6.18.64`），包含 **XRMesh智能组网**、核心管理服务与 Web 管理后台。

## 快速上手
- 开发前请先阅读 [CLAUDE.md](CLAUDE.md)，了解项目边界、目录说明与绝对红线。
- 阅读 [docs/EXTENSION-CONTRACT.md](docs/EXTENSION-CONTRACT.md)，了解必须保留和实现的通用离线扩展模块接口标准。
- 阅读 [docs/HARDWARE-AND-KNOWN-ISSUES.md](docs/HARDWARE-AND-KNOWN-ISSUES.md)，查看实机硬件基线与首批待修复的实机问题清单。

## 核心构建输入
- 上游源码与 feeds 锁：`locks/upstream-lock.json`
- OpenWrt 底座配置片段：`configs/xr1710g-base.config`、`configs/packages.config`、`configs/signing-and-ui.config`
- OpenWrt 源码树补丁：`patches/openwrt/001-*.patch` 至 `016-*.patch`（全部为标准 `-p1` 路径，见下方“应用补丁”）
- XR1710G 自定义软件包 feed：`feeds/xr1710g/`
- 公开 `usign` 验证公钥：`trust/firmware-release.pub`、`trust/extension-release.pub`

## 应用补丁
在 `locks/upstream-lock.json` 锁定提交的 OpenWrt 源码树**根目录**，按编号顺序以 `-p1` 应用全部补丁（001–016 的路径层一致，均相对源码根目录，如 `a/package/...`、`a/target/...`）：

```sh
cd openwrt   # 锁定提交的源码根目录
for p in /path/to/XR1710GC/patches/openwrt/0*.patch; do
	patch -p1 --forward --no-backup-if-mismatch < "$p" || { echo "failed: $p"; break; }
done
```

也可先用 `patch -p1 --dry-run` 逐个预检。`013`/`014` 依次修改 `wifi-scripts`（`PKG_RELEASE` 5→6→7），必须按顺序应用。

`015` 给 `package/firmware/wireless-regdb` 新增 `patches/510-us-6ghz-lpi-ap.patch`（`PKG_RELEASE` 1→2）：锁定的 `wireless-regdb-2026.09.03` 中 `country US` 的 6 GHz 规则为 `(5925 - 7125 @ 320), (12), NO-OUTDOOR, NO-IR`，内核因此把 59 个 6 GHz 信道全部标为 `no IR`，`hostapd` 无法起 AP。XR1710G 是插墙固定的室内路由器（FCC 47 CFR §15.407 低功率室内 LPI AP），补丁去掉 `NO-IR`、保留 `NO-OUTDOOR`，EIRP 上限设为 **18 dBm**（5 dBm/MHz × 20 MHz）。锁定的 `mt76` 驱动不做 PSD 换算，规则功率对 20 MHz 的信标/管理帧同样生效，因此按最窄的 20 MHz 取值；80/160/320 MHz 都低于 LPI 上限（24/27/30 dBm）。CA/GB/DE/FR/JP/TW/AU 的 6 GHz 本来没有 `NO-IR`，不受影响。6 GHz AP 的功率类型为 LPI：锁定的 ucode 版 `wifi-scripts` 对 HE/EHT 6 GHz 射频默认输出 `he_6ghz_reg_pwr_type=0`（schema 默认值 0），无需另行配置。

`016` 为 `package/network/config/firewall4`（`PKG_RELEASE` 1→2）提供通用的扩展契约 `/sbin/fw4` 包装器（原 `fw4` 移至 `/usr/libexec/xr1710g-fw4`）：未激活本地扩展时完全透明透传；当 root 独占的 `/etc/xr1710g/extension-active` 存在时阻止 `fw4 flush` 全表清空，并在存在 root 独占可执行文件 `/usr/libexec/xr1710g-modules/on-fw4` 时先行调用。对应离线测试见 `tests/sh/test-fw4-extension-hook.sh`。

### 准备 Go 模块缓存（离线构建）
`xr1710g-management-base` 的 Go 程序依赖 `golang.org/x/crypto` 与 `golang.org/x/sys`（版本与哈希见其 `src/go.sum`；`xr1710g-xrmesh` 没有外部模块）。包 Makefile 默认 `GOPROXY=off`、`-mod=readonly`，从 `build_dir/host/xr1710g-go-modules` 读取模块，编译时不联网。首次构建前（或 `make dirclean` 之后）在联网环境准备一次：

```sh
cd openwrt   # 源码根目录
M=$PWD/build_dir/host/xr1710g-go-modules
mkdir -p "$M"
(cd /path/to/XR1710GC/feeds/xr1710g/xr1710g-management-base/src && GOMODCACHE="$M" GOFLAGS=-mod=mod go mod download -x)
```

`go mod download` 按 `go.sum` 校验哈希。也可以在构建时传 `XR1710G_GO_PROXY=https://proxy.golang.org`，由构建自行下载（同样按 `go.sum` 校验）。

## 刷机后首次配网
1. 刷入固件并等待路由器启动完成（约 2–3 分钟）。
2. 连接路由器（任选其一）：
   - **Wi-Fi**：连接 `XR1710G-2G`（2.4 GHz）或 `XR1710G-5G`（5 GHz）。出厂为**开放网络，无需密码**，仅用于首次设置。
   - **网线**：电脑接到任一 LAN 口（`lan1`/`lan2`/`lan3`）。
3. 浏览器打开 **https://192.168.1.1**。路由器使用自签名证书，首次访问需在浏览器中选择继续访问。
4. 按页面提示创建管理员账号和密码，然后进入**网络设置向导**：
   - 设置上网方式（DHCP / PPPoE / 静态 IP）；
   - 设置 Wi-Fi 名称与**新的 Wi-Fi 密码（必填，8–63 位）**，保存后出厂开放网络即被加密；
   - 如果通过 Wi-Fi 连接，保存后请用新密码重新连接。
5. **6 GHz** 出厂关闭（6 GHz 必须用 WPA3，不能作为开放的首次设置网络）。在向导或“网络与无线 → Wi-Fi”中设好密码并开启后，直接在 **PSC 信道 37（80 MHz，可改为 160/320 MHz）** 起网，不依赖自动选信道。美国（US）按室内低功率 AP（LPI）使用 6 GHz（补丁 015）；若当前国家/地区的监管规则下 6 GHz 没有允许发射的信道，设置页会显示原因并保持关闭。

> 安全提示：出厂 Wi-Fi 是开放的，在完成首次设置前，附近的人也可能连上并抢先设置管理员账号。**建议首次设置前先不插 WAN 网线**，设好管理员账号与 Wi-Fi 密码后再插上 WAN。

### 管理访问范围
- 管理后台（HTTPS 443）默认对整个家庭内网开放（有线 LAN 口和本机 Wi-Fi）。可在“系统设置 → SSH”中开启“仅允许有线网口访问管理后台”，只允许 `lan2`/`lan3`。
- SSH（22）默认仅限有线 `lan2` 救援口，并且只接受公钥登录。
- 外网口 `wan` 在任何模式下都无法访问 22 和 443。

### 修改 LAN 地址
和普通家用路由器一样，修改 LAN 地址后立即永久生效：提交前页面会显示旧/新地址，确认后当前页面会断开。让电脑或手机重新连接网线 / Wi-Fi 获取新网段地址（手动设置静态 IP 的设备请改到新网段），再打开新地址（如 `https://192.168.100.1/`）重新登录。若新地址未能生效（网桥或 DHCP 起不来），路由器会自动恢复原地址。

### 地区与时间
“系统设置与维护 → 地区与时间”统一设置国家/地区（同时决定 Wi-Fi 监管域）与时区。时区只提供 8 个支持国家/地区（US / CA / GB / DE / FR / JP / TW / AU）的时区：美国列出全部时区（东部、中部、山地、亚利桑那、太平洋、阿拉斯加、阿留申、夏威夷及波多黎各、关岛、美属萨摩亚），其他国家/地区各一个主时区，另有 UTC。切换国家/地区时自动推荐对应时区。

### 上网方式与 DNS
“网络与无线 → 上网设置”和设置向导第 2 步都可以填写主 / 备用 DNS：静态 IP 必须至少填一个；DHCP / PPPoE 留空则使用运营商下发的 DNS，填写后改用自定义 DNS（`network.wan.dns`，`peerdns=0`）。

### 固件升级
“系统设置与维护 → 固件升级”只有两个入口：**选择一个固件文件“上传并升级”**，或**“检查在线更新 → 在线升级”**（从 GitHub 下载）。签名（`firmware-release.pub`）、板型、factory / ubootenv / ubootenv2 受保护卷与“已安装本地扩展则拒绝（rc=74）”全部由路由器后台自动校验，校验不通过就不会升级。通过后弹出确认（约 2–3 分钟、勿断电，可选是否保留配置），确认后后台调用 `xr1710g-sysupgrade` 刷写并重启。

发布用的固件文件把 usign 签名内嵌在镜像末尾（OpenWrt 标准 fwtool 签名块），路由器上传后用 `fwtool -s … -t …` 拆出签名再校验：

```sh
usign -S -m firmware.itb -s firmware-release.sec -x firmware.itb.sig   # 在离线签名机上
fwtool -S firmware.itb.sig firmware.itb                                 # 签名追加到镜像，得到单个上传文件
```

在线升级的发布清单仍分别提供镜像与 `.sig`，由路由器自行下载并校验。

### 配置备份与还原
“系统设置与维护 → 配置备份与还原”：设置备份密码后导出 `.xrbak` 文件（AES-256 + PBKDF2 加密）；还原时上传文件并输入同一密码，页面先显示将恢复的配置摘要，确认后写入并重启。备份包含系统名称与时区、地区、内网与 DHCP、静态绑定、上网设置（含 DNS 与宽带账号）、IPv6、三频 Wi-Fi、端口转发、NAS 限制与风扇档位；**不包含**管理员账号密码、SSH 与 HTTPS 私钥、XRMesh 配对信息与扩展模块。

### 端口转发与系统日志
- “网络与无线 → 端口转发”：手工添加 fw4 端口转发（TCP / UDP / TCP+UDP，单端口或范围），目标只能是内网设备，不能是路由器本身；路由器自身的 22 / 443 永不对外网开放。本固件不包含也不会启用 UPnP。
- “网络诊断 → 系统日志”：只读显示最近 500 条日志，可按关键字和级别过滤；密码、密钥、令牌等内容自动打码。

## 离线回归测试
测试代码位于 `tests/`，不会打包进固件。在 WSL/Linux 中运行：

```sh
bash tests/run-offline.sh
```

脚本依赖 `$XR_TOOLS`（默认 `~/xr1710gc-tools`）下的 Go 1.26 与本机 ucode，以及 Node.js（WSL 中可直接调用 Windows 的 `node.exe`）、`python3` 与 `unshare`。覆盖：全部 ucode 文件语法检查、ucode/shell/JS 单元测试、Go `vet`/`test` 与 `GOARCH=arm64` 交叉编译、扩展契约与红线守卫（`tests/guards.sh`）。

补丁 015 的测试（`tests/sh/test-regdb-us-6ghz.sh`）把 015 应用到锁定的 OpenWrt `wireless-regdb` 包目录，再把包内补丁打到锁定源码上，用源码自带的 `db2fw.py` 编译 `regulatory.db` 并解码核对。它需要两份按锁文件校验的输入：

```sh
T=${XR_TOOLS:-$HOME/xr1710gc-tools}; C=<locks/upstream-lock.json 中 openwrt 的 commit>
mkdir -p "$T/dl" "$T/src/openwrt-$C"
cp <OpenWrt 的 dl 目录>/wireless-regdb-2026.09.03.tar.xz "$T/dl/"   # SHA-256 须与锁文件一致
git -C <锁定提交的 OpenWrt 源码> archive "$C" package/firmware/wireless-regdb | tar x -C "$T/src/openwrt-$C"
```

`tests/sh/test-6ghz-psc37.sh` 在沙箱（`unshare -r`）里运行真实的出厂无线默认脚本，并驱动 `api-wireless.uc` 的 6 GHz 开启路径（PSC 37 @ 80/160/320 MHz，真实 `no_ir` 时仍拒绝）。

## 本地浏览器预览（Mock，不连路由器）
在仓库根目录运行（Windows 或 WSL 均可，只需 Node.js 18+）：

```sh
node tests/mock-ui-server.mjs              # 打开 http://127.0.0.1:8710/
node tests/mock-ui-server.mjs --port 9000 --scenario oobe
```

- 登录：用户名 `admin`，密码任意非空。
- 切换场景：打开 `http://127.0.0.1:8710/__mock`，可选场景如下：
  - `normal`：已配置好的正常状态；
  - `oobe`：首次设置；
  - `degraded`：风扇由硬件曲线控制、6 GHz 无可用信道（模拟未打补丁 015 时 US 全部 `no IR`）、无 WAN 上联。
- 页面使用真实的 `www-xr` 文件，所有接口由内存中的模拟数据应答，只监听 `127.0.0.1`。任何操作都不会影响真实设备。该脚本位于 `tests/`，不会打包进固件。

## 问题反馈（Bug Report）
如在实机使用中遇到问题，请先查看 [docs/HARDWARE-AND-KNOWN-ISSUES.md](docs/HARDWARE-AND-KNOWN-ISSUES.md)（例如 `lan1` 10G 口等已知限制），再前往本仓库 **Issues** 选择 **Bug Report** 模板提交，并尽量附带：
1. **固件版本与刷机方式**：后台右上角「系统信息」里的版本号（如 `base-1.0.1`），以及是否为保留配置升级或全新刷机。
2. **网络拓扑与连接方式**：WAN 上网方式（DHCP / PPPoE / 静态 IP）、问题发生在有线（哪个网口）还是 Wi-Fi（2.4G / 5G / 6G，国家/地区设置）。
3. **复现步骤与截图**：具体点了什么、预期行为是什么、实际报错或现象是什么（Web 报错可按 `F12` 看控制台/网络错误码）。
4. **已脱敏的系统日志**：前往后台「网络诊断 → 系统日志」复制问题发生前后相关日志（后台已内置密码/密钥自动打码，提交前仍请自行检查，**切勿贴出宽带密码、Wi-Fi 密码、SSH 私钥、`.xrbak` 备份文件或个人公网 IP**）。
