# XR1710G 实机硬件基线与已知待修复问题

## 1. 已核验的实机物理硬件基线（Brightspeed / Gemtek XR1710G）

以下硬件信息均已在真实 XR1710G 实机（OpenWrt 主线 `airoha/an7581`、`gemtek,xr1710g-ubi`、Linux `6.18.64`）上实测确认：

| 子系统 | 实机核验结果 |
| --- | --- |
| **SoC / CPU / 内存** | Airoha AN7581 / EN7581，4 核 ARMv8 Cortex-A53（`aarch64_cortex-a53`），内核可用内存约 1.78–1.8 GiB（实机空闲约 1.59 GiB），`zram0` 约 912 MiB。 |
| **闪存 / MTD / UBI** | 512 MiB SPI NAND（`vendor`、`chainloader`、`ubi`、`reserved_bmt`）。`mtd2`（`ubi`）含 5 个卷：`ubi0_0`（`fit`，static）、`ubi0_1`（`ubootenv`）、`ubi0_2`（`ubootenv2`）、`ubi0_3`（`factory`）、`ubi0_4`（`rootfs_data`）。**严禁改动 `ubootenv`、`ubootenv2`、`factory` 三个受保护卷。** |
| **USB 与本地存储** | 机壳与主板**无外置 USB 接口**。不开发本地数据盘、SMART、格式化或 Btrfs/RAID 管理；NAS 仅面向独立以太网设备（DHCP 识别 + 路由转发访问控制）。 |
| **物理网口（共 4 个）** | `wan`（10G，RTL8261BE PHY）、`lan1`（10G，RTL8261BE PHY，历史连通异常保持暂停）、`lan2`（1G，AN7581 PHY，主有线管理/救援口，SSH 限 `lan2:22`）、`lan3`（1G，AN7581 PHY，次管理/XRMesh 有线回程口，HTTPS 限 `lan2/lan3:443`）。命名由 `patches/openwrt/001-xr1710g-port-order.patch` 固定。 |
| **三频 Wi-Fi 7** | 单多频 `phy0`（`mt7996e` + `mt7996e_hif`，PCIe `14c3:7990` / `14c3:7991`）：`radio0`（2.4 GHz）、`radio1`（5 GHz）、`radio2`（6 GHz）。 |
| **温度传感器（9 路）** | `thermal_zone` `cpu-thermal` + hwmon 传感器 `mt7530_0:05`、`mt7530_0:08`、`mt7996_phy0.0`、`mt7996_phy0.1`、`mt7996_phy0.2`、`nct7802.temp1`、`nct7802.temp4`（另可见 `cpu-die-thermal`）。注意：**`nct7802.temp2_fault` 恒为 `1`**（主板该通道悬空未接，原始值约 `127875 m°C`，必须忽略，不得判为传感器故障）。 |
| **风扇控制器** | Nuvoton `NCT7802Y`（I2C 地址 `1fbf8000.i2c0/i2c-0/0-002e`），1 路 PWM 控制与测速（`pwm1`、`pwm1_enable`、`fan1_input`，`pwm1_mode=1`）。芯片硬件 Smart Fan IV 曲线为 `40/50/60/70/80 °C → PWM 54/69/95/199/255`。 |
| **NPU / PPE** | `1e900000.npu` 绑定 `airoha-npu`（`airoha-en7581-mt7996-npu-firmware`）。`flow_offloading` 与 `flow_offloading_hw` 默认保持为 `0`。 |
| **Web / RPC 运行参数** | 实机运行 `uhttpd -t 180 -n 3`（双栈 `:443`，并发脚本槽为 3）、`rpcd -t 180`。 |

---

## 2. 实机取证已确认的 7 项待修复问题（首批修复清单）

以下问题均已通过真实 XR1710G 硬件只读取证与源码核对完全实锤，建议按优先级逐一修复。

---

### 问题 1（P0）：修改 LAN IP 只能维持 90 秒、无法长期生效

#### 实机现象与证据
- 将 LAN IP 从 `192.168.1.1` 改为 `192.168.100.1` 后，路由器日志证实 **LAN 确实成功切到了 `192.168.100.1`**（DHCP 池切换为 `192.168.100.100–249`，`lan dns_reload_s=0 serving_s=1 rescue_s=1 rebind=1`）。
- 但**约 91 秒后**，`xrnetwork-trial` 90 秒看门狗触发自动回滚，将路由器恢复回 `192.168.1.1/24`（`request` 状态为 `phase=rolled_back`），而客户端电脑还停留在 `192.168.100.221/24` 网段，导致彻底失联且页面报 `network_unreachable`。
- 另发现回滚清理时会遗留 `/var/run/xr1710g-network/candidate/dhcp` 暂存文件。

#### 根因定位
1. **强依赖跨窗口 `window.opener.postMessage` 传票，手动访问新 IP 根本无法确认**：
   - `feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/trial.js`（第 5–41、128–165 行）要求新地址页面同时满足 `location.hostname === pending.address` 且拿到 `pending.ticket` 才显示“确认保存”按钮。
   - 但后端 `network/status` 不返回 `ticket`，只能靠旧页点击“打开新地址”弹窗通过 `window.opener.postMessage` 跨 origin 传给新窗口。
   - 只要用户**手动在新标签页打开 `https://192.168.100.1`**、先去操作系统改完 IP 再访问、浏览器拦截弹窗、或过自签名证书警告页丢失了 `window.opener`，页面上**根本不会出现确认按钮**，90 秒一到必然强制回滚，导致“改路由 IP 只能改 90 秒不能长期”。
2. **IPv6 旧源不兼容**：
   - 若管理员从 IPv6 ULA 地址访问后台发起改 IPv4，`trial.js` 的 `resume-lan` 解析仅接受 IPv4，跨窗口传票直接失效。
3. **网桥重配断连误报失败**：
   - `settings.js`（第 195–230 行）调用 `network/apply` 时，网桥切地址会断开旧 HTTP 连接（`status=0`），`api.js` 一律映射为 `network_unreachable` 并弹红色报错；在旧 origin 点击查询状态也会把断连误判成结束态。

#### 修复要求
- **彻底解决“无法确认/无法长期保存”**：
  - 允许用户在**新 LAN IP（直连有线 `br-lan`）使用管理员账号重新登录后**，在页面任意位置顶部的**全局倒计时确认横幅**直接点击“永久保存新地址”（不再强依赖脆弱的 `window.opener.postMessage` 跨窗传票；或者提供明确的用户可选项：带全局确认横幅的防失联试用模式 vs 确认风险后直接长期保存）。
  - 保留有线管理口与直连回程校验安全边界，严禁将票据放入 URL 查询串或放宽管理防火墙。
- **优化切换引导与异常态**：
  - 提交前清晰展示旧/新 IPv4 与 DHCP/静态客户端操作提示；切换瞬间旧连接断开显示“正在切换至新地址，请在切网后打开新地址确认”，不再弹红色 `network_unreachable` 报错。
  - 兼容从 IPv6 字面地址发起的 LAN IPv4 变更。
  - 为“超时自动回滚 / 主动撤销 / 应用失败”记录明确区分的脱敏终态原因；回滚清理时一并清理 `candidate/dhcp`。

---

### 问题 2（P0）：NCT7802Y 风扇保护无法接管，永久卡在 `protection / control_io`

#### 实机现象与证据
- 后台已保存预设 `strong`，但 3 次实机采样均显示：`pwm1_enable=2`、`pwm1=58`、风扇转速 `934–955 RPM`（最高温 `53.9 °C`），而软件控制器持续报告 `mode=protection`、`reason=control_io`、`target_pwm=255`、`verified=false`。
- 芯片硬件内置 Smart Fan IV 曲线（`40/50/60/70/80 °C → 54/69/95/199/255`）实际在工作，但软件完全无法接管或切档。

#### 根因定位（已核对芯片手册与内核驱动）
- **Nuvoton NCT7802Y 数据手册 §7.2.91** 及 Linux 内核 `drivers/hwmon/nct7802.c` 明确规定：`FANCTL1` 输出寄存器 `0x60`（即 sysfs `pwm1`）在 **Smart Fan IV 模式（`pwm1_enable=2`）下是只读的**，仅在**手动模式（`pwm1_enable=1`）下才可写**。
- `feeds/xr1710g/xr1710g-thermal/files/usr/sbin/xr1710g-fan-control`（`drive()` 及回退逻辑）以及开机脚本补丁 `patches/openwrt/011-xr1710g-fan-failsafe-pwm.patch` 均要求在 `pwm1_enable == 2` 时先写 `pwm1=255` 并回读验证等于 `255` 后才切 `pwm1_enable=1`，与真实芯片寄存器行为冲突，导致在真机上永远卡死在 `control_io`。

#### 修复要求
- 协调开机脚本（`patches/openwrt/011-xr1710g-fan-failsafe-pwm.patch`）与守护进程（`xr1710g-fan-control`）的交接，确保同一时刻只有一个 PWM 控制者。
- 接管链路改为：
  1. 切换 `pwm1_enable = 1`（手动模式），并紧接着写入 `pwm1 = 255`（缩短切手动到全速之间的间隔）；
  2. 独立回读验证 `pwm1_enable === 1` 且 `pwm1 === 255`，确认转速有效后再交由软件预设/温控曲线控制；
  3. 若切模式或全速验证失败，回退并保留已验证的硬件 Smart Fan IV 自动曲线（`pwm1_enable = 2`），记录失败阶段与实际 `mode/duty/RPM`，且故障未清除前继续禁止手动降速。
- Web UI 明确区分显示：“已保存预设 / 硬件自动曲线 / 软件接管中 / 全速保护生效”。
- 离线单元测试夹具必须模拟真实芯片行为：**`pwm1_enable == 2` 时写入 `pwm1` 不会改变回读值，仅在 `pwm1_enable == 1` 时可写并跟随**。

---

### 问题 3（P0）：Web API 全局排他锁并发阻塞 + 只读状态接口副作用与联网卡顿

#### 实机现象与证据
- 实机 `uhttpd -t 180 -n 3` 仅有 3 个并发脚本槽。页面加载时会同时并发拉取 7–8 个状态接口。
- 实机逐项审计发现：
  1. **`http.uc` 全局锁覆盖过宽**：`feeds/xr1710g/xr1710g-management-base/files/usr/share/xr1710g/http.uc` 在 `/var/run/xr1710g-web` 上持全局排他锁（`lock.lock('x')`）；绝大多数常规路由（含 Wi-Fi、设备列表、网络、热控、SSH、恢复、OTA，其中多项 `ubus` 等待长达 95–170 秒）在等待 `ubus` 返回期间仍全程占着排他锁，极易占满 3 个脚本槽引发跨页面队首阻塞。
  2. **`firmware/status` 在读取时同步联网并写磁盘**：系统页加载时自动调用 `firmware/status`（位于持锁路径），该方法不仅会初始化创建暂存目录，而且在自动检查开启且缓存过期时会**在读取接口内同步外联下载（内部超时高达 145 秒）并写缓存**。
  3. **多条只读接口存在文件系统副作用**：`diag/iperf_status`、`diag/speedtest_status`、`system/diag_poll`、`system/power_receipt`、`recovery/check` 在无活动任务/目录缺失时会用 `O_CREATE` 新建锁文件或运行目录。
  4. **单次 RPC 实测耗时参考**（本机直调 ubus，不含浏览器和全局锁）：
     - `mesh/inventory`：`1,006 ms`
     - `network/wifi_advanced_status`：`917 ms`（原生 `network.wireless.status` 仅 `1.39 ms`，存在明显重复调用/子进程开销）
     - `system/telemetry`：`476 ms`
     - `network/devices`：`157 ms`、`ssh/status`：`150 ms`、`network/status`：`115 ms`、`flowsense/status`：`111 ms`、`web/status`：`92 ms`、`thermal/status`：`10 ms`。

#### 修复要求
- **缩短全局锁粒度**：在 `http.uc` 锁内仅完成会话、CSRF、ACL 与参数校验，**执行独立只读 RPC 前立即释放 `/var/run/xr1710g-web` 排他锁**；登录/退出/改密与写操作保留各自串行与事务锁。
- **彻底消除只读接口的联网与写入副作用**：
  - `firmware/status` 改为纯读取本地缓存与暂存标记，严禁在状态读取中触发同步联网或创建目录；联网检查由显式“检查更新”按钮或独立后台调度触发。
  - 诊断、电源回执、恢复状态等查询接口在缺目录或锁文件时直接返回“空闲 / 未就绪”，不创建文件。
- **性能优化与前端超时保护**：
  - 优化 `wifi_advanced_status` 合并重复的 `network.wireless.status` 读取（保留真实的 `hostapd` 运行态判定），降低接近 1 秒的响应延迟。
  - 前端 `apiCall` 增加合理的请求超时控制，将“网络断开 / 请求超时 / 后端拒绝”明确区分展示，避免单接口异常拖死整页。

---

### 问题 4（P1）：开放 Wi-Fi 填密码“假保存成功” + 6 GHz 全频点 `no IR` 无法起网

#### 实机现象与证据
- 实机 2.4 GHz（US，信道 1，EHT20）与 5 GHz（US，信道 36，EHT80）当前均为 `encryption=none`（开放 AP，`ENABLED`）。
- 实机 6 GHz（US，`channel=auto`，EHT80，SAE，配置启用）`hostapd` 启动失败：`ACS: No available channels found`，`running=false / ap_not_running`（`netifd` 却显示 `radio2 up=true`）。
- 实机监管查询证实：`iw reg get` 对 US 6 GHz（`5925–7125 MHz`）标有 `NO-OUTDOOR, PASSIVE-SCAN`；`iw phy phy0 info` 中 **全部 59 个 6 GHz 频点（包括 PSC 37 及同 80 MHz 块的 33/41/45）均带 `no IR`**。

#### 根因定位
1. **开放 AP 填密码静默丢弃却返回成功**：
   - `settings.js`（第 426–441、513–530、587–602 行）允许在 `encryption=none` 时填写密码并原样提交；`api-wireless.uc`（第 189–203、237–245 行）见 `encryption=none` 直接删除 `key`，仍返回 `updated:true`！导致用户以为设了密码，实际仍是开放网络。
   - 此外，`updated:true` 在写完 UCI 并通知 `netifd reload` 后即返回，不反映 `hostapd` 是否真正发射。
2. **6 GHz `NO_IR` 与能力投影失真**：
   - 锁定版本 `wireless-regdb` 对 US 6 GHz 带 `NO-IR`，`hostapd` 不仅 ACS 过滤全部候选，固定信道路径（`hw_features.c`）也会检查 6 GHz 的 `NO_IR`。
   - `api-wireless.uc`（第 42–70 行）为 6 GHz 功率类型 0 保留了 `no_ir` 信道且未标注限制，向页面返回了 56 个看似可选的信道（含 37），造成配置与实际起网脱节。
3. **出厂默认凭据策略**：
   - 出厂初始化不应依赖写死在脚本里的固定共享密码常量，且 2.4/5 GHz 默认开放存在安全隐患。

#### 修复要求
- **密码与加密模式强校验**：
  - 设置页在“开放（无加密）”模式下禁用密码框，或输入密码时强制提示先选择加密模式（WPA2 / WPA2-WPA3 混合 / WPA3-SAE）；后端对 `encryption=none` 且附带非空 `password` 的请求返回明确校验错误，严禁静默丢弃并返回成功。
  - 保存结果清晰区分“配置已保存”与“各频段实际运行态（运行中 / 启动中 / 未起网及原因）”。
- **6 GHz 能力与默认策略**：
  - `api-wireless.uc` 的信道列表必须区分硬件频点与当前监管域实际允许发射的 AP 信道；“自动（ACS）”仅在存在有效非 `no_ir` 候选时可选。
  - 若当前监管条件下所有 6 GHz 频点均带 `no IR`（无合法可用 AP 信道），**出厂默认保持 6 GHz 关闭，并在设置页清晰显示不可用原因**（确保 2.4/5 GHz 正常可用）。
  - 待确认合规的监管/驱动配置后，优先以 **PSC 37 / 80 MHz（LPI `he_6ghz_reg_pwr_type=0`）** 作为 6 GHz 默认固定信道候选并在实机验收客户端关联。
- **出厂凭据优化**：去除硬编码固定默认无线口令常量，通过首次设置向导或设备唯一凭据完成加密初始化。

#### 最新进展（2026-12-05）：US 6 GHz `NO-IR` 根因与补丁 015
- **根因**：锁定的 `wireless-regdb-2026.09.03/db.txt` 中只有 `country US:` 的 6 GHz 规则带 `NO-IR`：`(5925 - 7125 @ 320), (12), NO-OUTDOOR, NO-IR`（CA/GB/DE/FR/JP/TW/AU 的 6 GHz 都没有）。内核因此把 59 个 6 GHz 频点全部标为 `no IR`，与实机 `iw phy` 一致；`hostapd` 的 ACS 与固定信道路径都拒绝起 AP。
- **补丁 015**（`patches/openwrt/015-xr1710g-wireless-regdb-us-6ghz-lpi.patch`）：新增 `package/firmware/wireless-regdb/patches/510-us-6ghz-lpi-ap.patch`（`PKG_RELEASE` 1→2），按 FCC 47 CFR §15.407 固定室内 LPI AP 把该行改为 `(5925 - 7125 @ 320), (18), NO-OUTDOOR`。18 dBm = 5 dBm/MHz × 20 MHz：锁定的 `mt76` 没有 PSD 换算，规则功率同样作用于 20 MHz 的信标/管理帧，所以按最窄宽度取值，80/160/320 MHz 均低于 LPI 上限。
- **功率类型**：锁定的 ucode `wifi-scripts` 对 HE/EHT 6 GHz 射频默认输出 `he_6ghz_reg_pwr_type=0`（LPI；`hostapd` 自身 C 默认值为 VLP，但不会走到该默认值），无需额外配置。
- **出厂默认**：`factory-wifi-defaults.uc` 的 6 GHz 仍为 `disabled='1'`、`encryption='sae'`、`ieee80211w='2'`、无密码，新增 `channel='37'`、`htmode='EHT80'`；在向导或无线页设好密码开启后直接在 PSC 37 起网，不依赖 ACS。`api-wireless.uc` 的 `no_ir` 防御保持不变：真实 `no_ir` 时仍不提供信道并拒绝开启（`six_ghz_no_ir`）。
- **离线验证**：`tests/sh/test-regdb-us-6ghz.sh`（015 以 `-p1` 无偏移应用到锁定包目录；500+510 应用到锁定源码；`db2fw.py` 编译并解码 `regulatory.db`：US 6 GHz 仅 `NO-OUTDOOR`、1800 mBm，其他国家逐条不变）；`tests/sh/test-6ghz-psc37.sh`（沙箱运行出厂脚本 + PSC 37 在 80/160/320 MHz 的开启路径 + `no_ir` 拒绝）；JS 测试覆盖向导与无线页。
- **待实机验收**：`iw reg get` 中 US 6 GHz 不再含 `NO-IR`，`iw phy` 6 GHz 频点无 `no IR`；开启 6 GHz 后 `hostapd` 在信道 37 / 80 MHz 起网，`he_6ghz_reg_pwr_type=0`，Wi-Fi 6E/7 客户端能关联；80/160/320 MHz 各测一次。

---

### 问题 5（P1）：快速设置向导（`wizard.js` STEP 3）关闭多频合一时缺少分频段密码框

#### 实机现象与证据
- 在快速设置向导 STEP 3 关闭“多频合一（Smart Connect）”后，页面展开了 `2.4 GHz / 5 GHz / 6 GHz` 三个 SSID 输入框，但下方仅渲染了一个左对齐在 `2.4 GHz` 下方的密码框。
- 实机复核 `wizard.js`（第 16–21、133–181、226–243 行）：整个向导共用单一 `form.wifiPassword` 字段并把同一密码提交给三个频段（而后端 `wifi_advanced_set` 在 `smart_connect=false` 时其实已支持各频段独立密码）。当实机 `has_password` 为 `false / false / true` 时，留空预检也会误导用户。

#### 修复要求
- 修改 `feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/pages/wizard.js`：
  - **关闭多频合一时**：展示三组对齐、带明确频段标签的 `SSID + 密码` 输入组，各自独立维护草稿；开启合一时合并为 1 组统一 `SSID + 密码`，切换回分频时恢复独立草稿。
  - **校验与留空语义**：SSID 按 1–32 字节（无控制字符），新密码按 8–63 字节（无控制字符）；分频模式仅对非空密码字段提交，留空仅在该频段已有适用目标加密的凭据时允许复用；预检精确指明缺少密码的频段（例如提示 2.4 GHz / 5 GHz 需设置密码，而已有有效凭据的 6 GHz 可留空复用）。
  - **摘要与隐私清理**：摘要页仅显示“将修改 / 将复用”，不回显明文；完成或退出向导后清空内存中的密码草稿；向导同步尊重 6 GHz 实际可用状态。

---

### 问题 6（P2）：设备列表因 6 GHz 未启动导致无线数据源整体标为 `false`

#### 实机现象与证据
- 实机 `network/devices` 正常返回已连接/未识别记录，且 2.4 GHz / 5 GHz 的 `hostapd.get_clients` 均成功返回，但因为 6 GHz AP 未启动（ubus 返回 rc=4），`sources.wireless` 整体被设为 `false`。

#### 根因与修复要求
- 定位在 `feeds/xr1710g/xr1710g-network/files/usr/share/ucode/xr1710g/network-observe.uc`（约第 132 行）。
- 改为按频段分别记录无线采集状态（或区分“部分频段可用 / 某频段已关闭”），单个频段未启用或异常时不得将整个 `sources.wireless` 一刀切标为失败。

---

### 问题 7（P2）：空态、降级状态与系统可观测性补齐

实机体检还核实了以下需要前端清晰表达或后端补齐的细节：
1. **时间与 NTP**：无 WAN 上联时 `ntpd` 无法同步，设备时间会落后较多（实机采样落后约 18.5 小时，影响日志绝对时间与 TLS/OTA 校验窗口）。系统时间页应明确区分“无 WAN 上联未同步”与“NTP 服务异常”。
2. **WPS 禁用原因**：硬件支持 WPS（`supported=true`），但在 2.4/5 GHz 为开放网络时 `eligible_count=0`（6 GHz SAE 本身不在 WPS 范围）。Wi-Fi 页禁用 WPS 按钮时应附带具体原因提示（例如提示需先开启 2.4/5 GHz WPA2 或过渡加密）。
3. **恢复与签名备份信任状态**：`factory`、`ubootenv`、`ubootenv2` 三个受保护卷存在且 `reset_ready=true`，但在未导入备份加密/签名信任材料时，页面应明确区分“底层保卷重置就绪”与“签名备份信任尚未配置”，且只读查询不得创建暂存目录。
4. **系统日志展示**：实机 `logd` 正常运行，当前 Web 路由表尚未提供系统日志查看接口；若后续在 Web UI 中增加系统日志视图，需设计只读、脱敏、限长的日志读取接口。

---

## 3. 修复状态（2026-12-04：离线修复完成，全部待实机验收）

以下改动均已通过 `bash tests/run-offline.sh`（ucode 语法与单元测试、shell 测试、JS 测试、Go vet/test 与 arm64 交叉编译、契约守卫）。实机验收需设备所有者单独授权。

| 问题 | 改动要点 | 实机验收要点 |
| --- | --- | --- |
| 1 LAN 改地址 | **第 3 轮（设备所有者要求）改为常规路由器的直接生效**：`network.uc` 在 `activateTrial` 确认 `br-lan` 已带新地址、DHCP 已服务新网段后立即 `finish()` 并记录 `committed`，不再等待 90 秒确认；合法性校验、原子写入、日志与看门狗仍保留，仅作为应用过程中的崩溃/断电保护，应用失败自动恢复原地址（`apply_failed`）。删除 `network/confirm_current` / `cancel_current`、全局倒计时横幅与“90s ROLLBACK GUARD”。提交前弹窗显示旧/新地址与切网后的访问方法；连接中断按“正在切换”处理（90 秒内无应答即视为已切换，并提示失败时原地址仍可用）。WAN/WAN6 仍由页面在上联可用后确认、否则 90 秒自动回滚。回滚清理 `candidate/dhcp`。 | 192.168.1.1 → 192.168.100.1，确认后无需再次确认，重启后仍为新地址；`/etc/xr1710g/network-rollback/trial` 不残留。 |
| 2 风扇接管 | `fan-handover.uc`：先切 `pwm1_enable=1` 再写 `pwm1=255`，分别回读模式、占空比与转速；失败则回到 `pwm1_enable=2`（`mode=hardware_auto`，30 秒重试）。补丁 `011` 同步改顺序，并写 `/var/run/xr1710g-fan-curve` 完成标记，避免与守护进程抢控制权。页面区分“已保存预设 / 硬件自动曲线 / 软件接管中 / 全速保护生效”。 | `pwm1_enable=1`、`pwm1` 跟随预设，`mode=auto`、`verified=true`。 |
| 3 全局锁与副作用 | `http.uc` 只在会话、CSRF、ACL 与参数校验期间持全局锁，调用 ubus 前释放；写操作排队使用独立写锁；固件上传也不再持全局锁。`firmware/status` 不联网、不建目录（返回 `notice_stale`，由页面后台调用 `check_ota`）。诊断、电源回执、恢复检查、时间状态、无线状态等查询不再创建文件。`wifi_advanced_status` 只读取一次 `network.wireless status`，并缓存 hostapd 能力探测结果。前端请求加超时，区分断网、超时与后端拒绝。 | 并发打开多个页面不再卡住；系统页加载不触发外网请求。 |
| 4 Wi-Fi 校验与 6 GHz | 开放网络带密码返回 `password_requires_encryption`，前端禁用密码框；6 GHz 带 `no_ir` 的频点不再作为可选 AP 信道（`unavailable_reason=regulatory_no_ir`），无可用信道时拒绝开启（`six_ghz_no_ir`）；保存返回 `runtime_pending`，页面另行显示各频段实际运行状态。补丁 015 去掉 US 6 GHz 的 `NO-IR`（LPI AP，18 dBm），出厂 6 GHz 默认 PSC 37 / EHT80（仍关闭、SAE、PMF 必需）。 | 开启 6 GHz 后在 37 / 80 MHz 起网（再测 160/320），客户端关联；2.4/5 GHz 正常。 |
| 4 出厂凭据 | 删除写死口令 `xr1710g0`；2.4/5 GHz 出厂为开放的 `XR1710G-2G`/`XR1710G-5G`（仅用于首次设置），6 GHz 出厂关闭。管理后台默认对整个 `br-lan` 开放（含 Wi-Fi，可切换为仅有线）。 | 无网线时用手机连 Wi-Fi 完成首次设置。 |
| 5 向导分频段密码 | 新增 `wifi-validate.js`；关闭多频合一时显示三组对齐的“SSID + 密码”，两种模式的草稿各自保留；精确提示哪些频段缺密码；摘要只显示“将修改 / 沿用”，不显示明文；完成或离开向导后清空密码草稿；6 GHz 不可用时不提交开启。 | 关闭多频合一后三组输入正常，留空提示准确。 |
| 6 设备列表无线源 | `wirelessClients()` 按频段记录 `ok/off/starting/not_running`；只有全部频段都读不到时 `sources.wireless` 才为 false；新增 `wireless_partial`、`wireless_bands`，客户端页说明哪些频段未计入。 | 6 GHz 未起网时 2.4/5 GHz 客户端仍正常显示。 |
| 7 空态与可观测性 | 时间页新增 `sync_state`：`synced` / `disabled` / `no_wan` / `ntp_error`；WPS 不可用时返回 `reason=no_secured_ap` 并显示原因；恢复面板区分“受保护卷就绪”与“签名备份信任未配置”。 | 无 WAN 时显示“尚未连接外网”。 |

**第 4 轮（2026-12-04，面向公开发布的功能补齐，全部待实机验收）**：

| 功能 | 改动要点 | 实机验收要点 |
| --- | --- | --- |
| WAN 自定义 DNS | `network-layout.uc` `wanDns()`：最多 2 个单播 IPv4；静态 IP 必填，DHCP/PPPoE 可选（填写则 `peerdns=0`）。`network/status` 回显 `dns`/`peerdns`；SSH 菜单静态 IP 也询问 DNS。 | 静态 IP + 自定义 DNS 上网正常；DHCP 下改 DNS 后 `/tmp/resolv.conf.d` 使用新 DNS。 |
| 网页真正升级 | 页面只保留“上传一个固件文件”与“在线升级”：上传走 `/firmware/upload_package`（签名由 `fwtool -S` 内嵌），后端 `stage_package` 用 `fwtool -q -s sig -t image` 拆分，没有内嵌签名则拒绝（`unsigned_image`），其余校验全在后台，不通过不弹升级确认。`firmware/apply` 在校验通过后把镜像与签名复制到私有目录，3 秒后后台调用 `/usr/sbin/xr1710g-sysupgrade`（不保留配置时加 `-n`），结果写入 `upgrade/result`（`starting`/`flashing`/`failed`+rc），`firmware/status` 回报。去掉 `dry_run`。离线测试用假脚本替代 wrapper。 | 本地 .itb+.sig 与 OTA 各升级一次（保留/不保留配置）；装扩展时显示 rc=74 拦截。 |
| 网页配置备份/还原 | 删除旧的公钥加密 backup/check/restore 与 `recovery-network.uc`。新增 `recovery/export`、上传 `/recovery/upload_config`（128 KiB）、`import_check`、`import_apply`；`recovery-config.uc` 白名单收集与逐字段校验；openssl AES-256-CBC + PBKDF2（20 万次）加密，密码经 0600 私有文件传给 openssl；还原前加锁并保留原文件，失败则逐个恢复，成功后重启。SSH 菜单备份/恢复项改为提示到网页。 | 导出 → 恢复出厂 → 导入还原，Wi-Fi/PPPoE/转发规则全部恢复；错误密码被拒。 |
| 系统日志 | `api-log.uc`：`logread -l 500` 解析与脱敏，`system/log` 只读、不建文件、走 `concurrent` 路由（不占写锁）。 | 日志页可过滤，口令类字段显示为 `***`。 |
| 端口转发 | `network-config.uc`：`forward_add`/`forward_set`/`forward_del` 进入原有预览 → 确认事务（版本校验、日志回滚），写 `firewall` 的 `xrpf_*` redirect；目标必须是内网主机且不是路由器任一地址；重叠端口、同名与超过 64 条拒绝；`firewall reload` 后校验 management 规则、NAS 链、offload 0/0 与 dstnat 规则，失败自动回滚。外部 22/443 可转发到内网设备（设备所有者决定）。守卫禁止 UPnP 包。 | 外网访问转发端口到内网设备成功；外网 22/443 仍不能到达路由器自身。 |
| 审计修复（2026-12-04） | P0：`xr1710g.recovery` 的 `status`/`reset_check` 删除已废弃的 `backup_available`/`recipient_ready`/`restore_trust_ready`（引用已删除变量，实机会抛 ReferenceError）。新增编译器级未声明变量检查 `tests/ucode/lint-globals.c`（覆盖全部 ucode 文件，含函数前向引用），借此又发现并修复 `api-wireless.uc` 中 `passwordAccepted` 在声明前被 `wifi_advanced_set` 调用（Wi-Fi 设置保存会崩溃）。`tests/ucode/test-rpcd-runtime.uc` 用本机 ucode 真实执行 recovery 的 status/reset_check。端口转发规则名改为 ≤64 字节（前后端一致）；备份导出时不再支持的旧时区回退 UTC、超长旧规则名按 UTF-8 边界截断；SSH 菜单改内网地址改为事先提示“立即生效、连接会断开”，去掉 90 秒回滚文案（仅 WAN 保留）；Makefile：recovery `PKG_FILE_DEPENDS` 只保留路径、补 `ucode-mod-ubus`，`usign`/`ucode-mod-nl80211` 移到实际使用者 management-base，web-ui 补 `PKG_FILE_DEPENDS`。 | Web 系统维护页恢复出厂区正常显示；Wi-Fi 设置页保存成功；SSH 菜单改内网地址提示正确。 |

**刷机前只读审计修复（2026-12-04，全部离线通过，待实机验收）**：

| 项 | 改动要点 | 实机验收要点 |
| --- | --- | --- |
| P0 网页升级被 SSH 门禁拦截 | `xr1710g-sysupgrade` 新增 `-W <票据>`：`firmware.go` 校验通过后在 root 专用 `0700` 目录 `/var/run/xr1710g-upgrade-handoff` 写一次性票据（内容为已校验镜像的 SHA-256），包装脚本核对属主/权限/大小后立即删除票据，并在复制镜像后比对摘要；无票据时仍要求有线 SSH 会话（`xr1710g-extension-channel`）。验签、板型、三保护卷与扩展拦截不变。退出码区分：`74` 仅表示已装扩展，`65` 签名/镜像、`75` 忙、`77` 入口未授权、`70` 其他；页面逐一显示。升级任务持有 `upgrade.lock`（经 fd 继承，任务结束即释放），运行中或已交给 procd 后拒绝二次启动（`upgrade_in_progress`）。`tests/sh/test-sysupgrade-gate.sh` 在沙箱里跑真实包装脚本的门禁分支。 | 网页上传升级与在线升级各一次（保留/不保留配置）；连点两次“升级”第二次被拒；装扩展时仍显示 rc=74。 |
| P0 端口转发 fw4.lock 自锁 | `network.uc`：发布 `/etc/config/firewall` 后先释放 `fw4.lock` 再 `firewall reload` 与运行态校验；失败回滚前重新取锁发布原文件，`rollback()` 在 reload 前同样释放。 | 新增/启停/删除转发规则不再卡住，失败可自动回滚。 |
| 扩展契约打通 | `http.uc` 声明式扩展路由 `/api/manage/ext/<id>/<action>` 与上传槽（读取 `extension.d/<id>.json`，对象限定 `xr1710g.ext.<id>`，复用会话/CSRF/同源/ACL，调用前释放全局锁）；`extension-installed` 须 root 属主且组/其他不可写；rpcd `admin` 授权 `xr1710g-ext-*` ACL 组。`extensions.js` 支持 `/assets/ext/x.js` 与裸文件名，全部钩子可选且隔离。WAN/WAN6 生效后调用 `on-dns-refresh`；`fabric.uc` 同步检查 `extension.d`；`xr1710g-rescue-config` 放行 `extension.d/<id>.nft` include。`ssh.go` 端口保留只剩 53/443/9443，外加扩展声明的 `reserved_ports`。 | 未装扩展时页面无任何扩展痕迹、无多余请求。 |
| 网络/无线细节 | `publish()` 用 `inode`+`dev` 钉住文件；SSH 关闭时 LAN/WAN 修改不再强制救援监听器；`servingLAN()` 要求 dnsmasq 的 `dhcp-range` 落在当前网段；启用转发与改 LAN 地址前复查目标不是路由器地址；`liveForwards()` 同时核对 DNAT 目标地址与端口；切换地区时 6 GHz 即使保持关闭也写入新 `country`；无实时信道数据时 6 GHz 不再标为可用（`channel_data_unavailable`）；WAN 自定义 IPv4 DNS 时 `wan6.peerdns=0`。 | 关 SSH 后改 LAN 成功；US↔TW 切换后备份可正常导出；双栈只用自定义 DNS。 |
| 恢复/备份/日志/风扇 | 恢复出厂要求 `ubi0_0..4` 严格为 `fit static / ubootenv dynamic / ubootenv2 dynamic / factory static / rootfs_data dynamic`（与补丁 009 一致）。备份格式 2：密文后附 `MAC <salt> <HMAC-SHA256>`（口令经 PBKDF2 派生 MAC 密钥，先验 MAC 再解密，格式 1 拒绝）；`import_check` 返回暂存文件 `sha256`，`import_apply` 必须提交同一摘要（`backup_changed`）；还原失败的写回逐个复核（`restore_rollback_failed`），风扇预设失败如实返回。`logread` 加 5 秒超时、私钥跨行遮蔽；`xr1710g.system` 读取上限 8 KiB。`management.nft` 的 WAN 禁令始终含 22。写锁排队与慢上传在执行前复核密码代次。风扇仅在 `xr1710g-fan-curve=ok` 且回读 `pwm1_enable=2` 时才算恢复硬件曲线。总览页在 2.4/5 GHz 仍为开放网络时提示设置密码。 | 导出→改一个字节→导入被拒；双标签页分别上传不同备份，旧页面还原被拒。 |
| 构建 | management-base 依赖补 `+openssl-util +flock`；补丁 013/014 改为标准 `-p1` 路径，README 增加补丁应用说明。 | 在锁定源码树按 README 应用 001–014 无冲突。 |

**整机编译前收口（2026-12-04，全部离线通过，待实机验收）**：

| 项 | 改动要点 | 实机验收要点 |
| --- | --- | --- |
| 备份密码可选 | 导出时密码留空 → 未加密格式 2（`XR1710G-CONFIG-BACKUP 2 PLAIN`、单行 JSON、`SHA256 <hex>` 完整性行，`recovery-config.uc` `sealPlain/openPlain`），页面在未填密码时提示“未加密备份包含 Wi-Fi 与宽带密码”；填写 8–128 位 → 原 AES-256 + HMAC-SHA256 格式。还原时后端自动识别：明文备份无需密码直接校验摘要并可一键还原（改动一个字节 → `backup_corrupted`）；加密备份返回 `backup_password_required`，页面才显示备份密码框。格式 1 仍拒绝。 | 不填密码导出 → 恢复出厂 → 导入无需密码即可还原；加密备份仍需正确密码。 |
| SSH 端口与扩展 | `ssh.go` 拆成 `basePort()`（读取现有配置用）与 `validPort()`（只校验“改到的新端口”，含扩展 `reserved_ports`）；保持当前端口提交永远可行。 | 安装声明了当前 SSH 端口的扩展后，SSH 设置页仍可打开和保存。 |
| 运行时细节 | 还原时 `wan6.peerdns` 与 WAN 自定义 DNS 联动；风扇开机曲线 `failed/missing` 时即使 `pwm1_enable==2` 也报 `hardware_unconfirmed`，页面显示“硬件曲线未确认”（危险色）；NTP 改服务器后的 `on-dns-refresh` 与 WAN 一致（`timeout 20`、失败只记日志、不回滚时间设置）；`http.uc` 上传在持写锁时删除暂存文件，写锁后与上传后都复核会话未过期；`xr1710g.extension` 描述文件上限统一 64 KiB。 | 风扇开机曲线失败时页面不显示“（安全）”；NTP 修改在扩展钩子失败时仍保存。 |
| 转发与测试 | `liveForwards()` 在无启用规则时也核对 `dstnat_wan` 不残留任何已删除/已停用转发（链不存在视为干净）；`test-sysupgrade-gate.sh` 先按字面屏蔽沙箱与源码树前缀再匹配固件固定路径，仓库位于 `/tmp/xr1710gc-*` 时不再误报。`extensions.js` 全部可选钩子对同步抛错、异步拒绝与抛错的 getter 统一兜底。 | 删除最后一条端口转发后外网不可再访问该端口。 |

## 4. 后续实机诊断补充区
后续从实机新采集到的任何诊断结论，可直接按编号（问题 8、问题 9……）追加记录在此处即可，无需重新迁移仓库。
