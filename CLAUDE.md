# CLAUDE.md — XR1710G 底座固件与 Web 管理后台开发说明

## 1. 项目范围
本仓库存放 **Brightspeed / Gemtek XR1710G** 的干净 OpenWrt 官方主线底座固件、管理后端服务、**XRMesh智能组网** 以及 Web 管理后台（`feeds/xr1710g/xr1710g-web-ui`）。

- **目标平台**：OpenWrt 官方主线 `airoha/an7581`，板型 `gemtek_xr1710g-ubi`，Linux `6.18.64`（版本与下载校验锁定在 `locks/upstream-lock.json`）。
- **核心架构**：单一通用的干净路由器底座固件 + **中立、标准的离线签名本地扩展模块接口**（详见 `docs/EXTENSION-CONTRACT.md`）。
- **组网产品命名规范**：
  - 英文名：**XRMesh**
  - 中文名：**XRMesh智能组网**
  - 底层守护进程/程序名：`xrmesh`（保持不变）
  - 产品理念：**全屋一张网，智能互联。**

## 2. 目录结构说明
- `configs/` — 锁定的 OpenWrt 底座配置片段（`xr1710g-base.config`、`packages.config`、`signing-and-ui.config`）。
- `locks/upstream-lock.json` — 锁定的 OpenWrt 主线提交、feeds 提交以及全部上游源码归档 SHA-256。
- `patches/openwrt/` — 已验证的板级、PHY/PCS、安全升级保护、风扇脚本、uhttpd 加固、`wifi-scripts`、`wireless-regdb`（US 6 GHz LPI）与 `firewall4` 扩展钩子补丁（`001`–`016`）。
- `trust/` — **仅存放公开验证公钥**（`firmware-release.pub`、`extension-release.pub`）。签名私钥严格离线保管，绝不进入仓库。
- `feeds/xr1710g/` — 9 个底座功能软件包：
  - `xr1710g-management-base`：HTTPS API 网关（`http.uc`）、`xr1710g-webctl`、签名原位升级入口（`xr1710g-sysupgrade`）、无线/时间/遥测 ucode 接口、扩展槽服务（`xr1710g.extension`）。
  - `xr1710g-web-ui`：静态 Web 管理后台（`/www-xr`），内置前端扩展动态加载器（`assets/extensions.js`）。
  - `xr1710g-network`：LAN/WAN/WAN6 事务配置（LAN 改地址校验后原子写入并立即永久生效，应用失败自动恢复；WAN/WAN6 带 90 秒自动回滚保护）、DHCP 静态绑定、路由 NAS 访问控制规则。
  - `xr1710g-thermal`：NCT7802Y 风扇温控守护进程（`xr1710g-fan-control`）与档位预设。
  - `xr1710g-xrmesh`：XRMesh 网关/叶节点配网、角色切换与控制器。
  - `xr1710g-recovery`：签名配置备份/恢复与 UBI 受保护卷校验。
  - `xr1710g-system`、`xr1710g-flowsense`、`xr1710g-ssh-menu`：ZRAM/时间/电源、流量遥测及 SSH 控制台菜单。
- `docs/EXTENSION-CONTRACT.md` — 必须严格保留并实现的《XR1710G 离线签名本地扩展接口规范》。
- `docs/HARDWARE-AND-KNOWN-ISSUES.md` — 实机已核验的硬件基线与首批待修复的实机问题清单。

## 3. 绝对红线（严禁违反）
1. **严格遵循实机物理硬件边界**：
   - XR1710G **没有外置 USB 接口**——严禁添加 USB 存储、本地数据盘、SMART、分区格式化或 Btrfs/RAID 功能；NAS 功能仅支持独立以太网 NAS（DHCP 识别 + 转发访问控制）。
   - 物理网口共 **4 个**：`wan`（10G）、`lan1`（10G）、`lan2`（1G 有线管理救援口）、`lan3`（1G）。必须保留现有网口命名（`patches/openwrt/001-xr1710g-port-order.patch`）。
   - **严禁在 WAN 口暴露 SSH（`:22`）或 HTTPS（`:443`）**（`management.nft` 的 `inet` 规则：`iifname != { "lo", "br-lan" }` 一律丢弃）。
   - SSH（`:22`）只开放给有线救援口（默认 `lan2`，可选 `lan2`+`lan3`），严禁在无线接口暴露。
   - HTTPS 管理后台（`:443`）与首次设置（OOBE）：经设备所有者 2026-12-04 授权（面向公开发布、无网线用户也能配置），默认对整个 `br-lan`（有线 LAN 口 + 本机 Wi-Fi）开放；可切换为仅有线 `lan2`/`lan3`（`dropbear.main.xr_web_ingress=wired`）。
   - 出厂 Wi-Fi：`XR1710G-2G` / `XR1710G-5G` 开放网络仅用于首次设置，向导强制设置新的 Wi-Fi 密码；6 GHz 出厂关闭；严禁内置任何共享默认口令。
   - `lan1`（10G LAN）存在历史连通性悬案，未经设备所有者明确授权不得重测或标为已修复。
2. **UBI / FIT 刷机与分区安全**：
   - 严禁修改、格式化或覆盖受保护的 3 个 UBI 卷：`ubi0_1`（`ubootenv`）、`ubi0_2`（`ubootenv2`）、`ubi0_3`（`factory`）。
   - 必须保留 `patches/openwrt/002-xr1710g-preserved-ubi-fit.patch` 与 `009-xr1710g-upgrade-stage2-hardening.patch` 的防误刷保护机制。
3. **禁止打包闭源二进制**：
   - 严禁将原厂闭源二进制或闭源内核模块打包进固件或提交进源码树。所有硬件修正必须是可读、可逆的开源驱动或 DTS 补丁。
4. **完整保留扩展模块接口规范**：
   - 必须保留 `configs/xr1710g-base.config` 中的内核与标准网络组件、`trust/extension-release.pub` 公钥，以及 `docs/EXTENSION-CONTRACT.md` 定义的全部接口。
   - **未安装扩展模块时**，固件和 Web 后台必须完全干净：无任何扩展菜单入口、无报错、无多余占位文案。
5. **实机操作与密钥安全边界**：
   - 未经设备所有者针对本次操作明确授权，严禁 SSH 连接实机（包括只读）、修改路由器配置、重启服务或刷机。
   - 严禁读取、输出或提交任何 `.sec` 签名私钥、SSH 私钥或用户明文密码。

## 4. 工程取向与离线验证
- 目标是**家用路由器：安全、可靠、稳定、不留漏洞**。保留真正有效的安全边界（WAN 隔离、会话/CSRF、签名升级、受保护卷、扩展契约），不为防御而叠加妨碍正常家用的检查。
- 每次改动后在 WSL 运行 `bash tests/run-offline.sh`（ucode 语法与单元测试、shell 测试、JS 测试、Go vet/test 与 arm64 交叉编译、`tests/guards.sh` 契约与红线守卫）。`tests/guards.sh` 固定的文件哈希只能在设备所有者批准后更新。

## 5. 当前开发优先级
1. **优先修复实机已暴露的 5 项核心问题**（详见 `docs/HARDWARE-AND-KNOWN-ISSUES.md`）：NCT7802Y 风扇切换软件接管顺序、6 GHz 出厂默认信道与 ACS、LAN 改地址确认与回滚体验、快速设置向导关闭多频合一时的三频独立密码框、以及 Web API 网关（`http.uc`）全局排他锁并发阻塞。
2. **打磨与现代化升级 Web UI 和管理体验**：先保证功能稳定准确，再优化界面交互与响应速度，保持轻量化。
3. **完善并自测通用扩展接口**：按 `docs/EXTENSION-CONTRACT.md` 补全通用离线扩展安装/卸载与 `/api/manage/ext/*` 动态挂载能力（仅在单元测试中用极简示例夹具验证，绝不打包进生产固件）。
