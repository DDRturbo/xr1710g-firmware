import { forms } from './forms.js';

// Tri-lingual dictionary (zh-CN default, en, zh-TW) — ZERO banned terms.
const DICT = {
  'zh-CN': {
    appTitle: 'XR1710G 路由器管理后台',
    brandSub: 'TRI-BAND · 10GbE',
    navHeading: '功能导航',
    nav: {
      wizard: '网络设置向导',
      map: '网络地图',
      clients: '客户端',
      mesh: 'XRMesh智能组网',
      network: '网络与无线',
      diag: '网络诊断',
      system: '系统设置与维护'
    },
    bnav: { map: '网络地图', clients: '客户端', mesh: '组网', network: '网络', system: '系统' },
    pages: {
      wizard: ['网络设置向导', '分步完成上网、组网与三频无线设置', '设置向导'],
      map: ['网络地图', '连接与设备实时状态', '网络地图'],
      clients: ['客户端', '在线设备与接入管理', '客户端'],
      mesh: ['XRMesh智能组网', '全屋一张网，智能互联。', '智能组网'],
      network: ['网络与无线', '上网、内网、三频无线与 NAS 访问限制', '网络设置'],
      diag: ['网络诊断', '连通测试、路由追踪与受控测速', '网络诊断'],
      system: ['系统设置与维护', '散热、账号安全、时区、SSH、固件升级与电源', '系统维护']
    },
    common: {
      showPassword: '显示密码',
      hidePassword: '隐藏密码',
      save: '保存设置',
      apply: '立即生效',
      cancel: '取消',
      confirm: '确认',
      refresh: '刷新',
      iperfTimeout: '等待超时，服务器可能仍在运行',
      apPrevious: '已保存，旧接入点仍在线',
      noEligible: '当前没有合格的加密接入点',
      roleFailed: '角色查询失败',
      delete: '删除',
      add: '添加',
      start: '开始',
      stop: '停止',
      close: '关闭',
      loading: '正在读取…',
      saved: '设置已保存生效',
      failed: '操作未完成',
      online: '已连接',
      offline: '未连接',
      enabled: '已开启',
      disabled: '已关闭',
      unknown: '未知',
      wired: '有线',
      logout: '退出登录',
      themeLight: '切换到浅色方案',
      themeDark: '切换到深色方案',
      language: '语言',
      sysinfo: '系统信息',
      expandSysinfo: '展开系统信息',
      collapseSysinfo: '收起系统信息',
      uptime: '已运行',
      used: '已使用',
      free: '剩余',
      total: '总计',
      all: '全部',
      wanUp: '外网已连接',
      wanDown: '外网未连接',
      settingsLink: '设置 →',
      notSupported: '当前底座组件暂不支持此项'
    },
    auth: {
      firstBoot: 'XR1710G · 首次开箱',
      pendingPwd: '待设置管理员密码',
      oobeHead: '设置管理员密码',
      oobeWelcome: '欢迎使用 XR1710G 路由器',
      oobeSub: '先设置管理员密码，再进入网络设置向导',
      oobeBannerTitle: '首次使用请先设置管理员密码',
      oobeBannerBody: '请连接路由器的 Wi-Fi（XR1710G-2G / XR1710G-5G，初始无密码）或用网线连接 LAN 口，然后完成初始设置。设置完成前无法进入其他管理功能。',
      newPwd: '新密码',
      confirmPwd: '确认密码',
      curPwd: '当前密码',
      pwdPlaceholder: '至少 8 位',
      oobeBtn: '保存密码并进入网络设置向导',
      strength: '密码强度',
      ruleLen: '至少 8 位（最长 128 位）',
      ruleAscii: '仅含数字、大小写字母与常用符号',
      ruleNoEdge: '首尾无空格且不含控制字符',
      ruleMatch: '两次输入一致',
      loginHead: '管理员登录',
      loginTitle: 'XR1710G 路由器',
      loginPwd: '管理员密码',
      loginBtn: '登录',
      wiredTip: '管理后台仅对家庭内网（有线 LAN 口与本机 Wi-Fi）开放，外网（WAN）无法访问。',
      wrongPwd: '密码不正确，请核对后重试。',
      rateLimited: '尝试次数过多，请 60 秒后再试。',
      pwSavedRelogin: '管理员密码已修改，请使用新密码重新登录。',
      pwLocalNote: 'XR1710G // 密码保存在本机，不会上传'
    },
    sysinfo: {
      cpu: 'CPU',
      ram: 'RAM 内存',
      ports: '以太网接口',
      addrs: '本机地址',
      lanIp: '内部网络 IP',
      lanMac: 'LAN MAC 地址',
      mac2g: '2.4 GHz MAC 地址',
      mac5g: '5 GHz MAC 地址',
      mac6g: '6 GHz MAC 地址',
      linked: '已联机',
      slow: '降速提示',
      unplugged: '未插入',
      portWan: '10G 上网口',
      portLan1: '10G 网口 1',
      portLan2: '1G 管理口',
      portLan3: '1G 网口 3'
    },
    thermal: {
      title: '散热与风扇',
      auto: '自动',
      quiet: '静音',
      balanced: '均衡',
      strong: '强冷',
      temp: '最高温度',
      rpm: '风扇转速',
      overheat: '过温保护已介入，风扇以满速运行'
    },
    system: {
      reboot: '安全重启',
      poweroff: '安全关机',
      poweroffDesc: '关闭系统后需重新接通电源才能开机。确认立即关机吗？',
      rebootDesc: '路由器将重启并短暂中断网络连接。确认立即重启吗？',
      webTitle: '网页管理后台',
      webDisableBtn: '关闭网页后台',
      webDisableWarn: '关闭前将自动核对 1G 管理口（LAN2）有线 SSH 公钥救援通道；关闭后可经 SSH 中文菜单重新开启。',
      sshTitle: 'SSH 命令行与登录公钥',
      sshWanNever: '上网口（WAN）与无线接口永不开放 SSH，仅允许受控有线口；WAN 也永远无法访问管理后台。',
      sshKeyWarn: '仅粘贴 .pub 公钥内容，严禁粘贴私钥或附加命令选项。最后一把救援公钥受保护不可删除。',
      fwTitle: '固件升级',
      extensionBlock: "检测到本机已安装本地扩展模块，请先通过有线 SSH 卸载该扩展后再升级固件。",
      fwNotesSafe: '更新说明（纯文本展示）'
    }
  },
  en: {
    appTitle: 'XR1710G Router Console',
    brandSub: 'TRI-BAND · 10GbE',
    navHeading: 'NAVIGATION',
    nav: {
      wizard: 'Setup Wizard',
      map: 'Network Map',
      clients: 'Clients',
      mesh: 'XRMesh',
      network: 'Network & Wi-Fi',
      diag: 'Diagnostics',
      system: 'System & Maintenance'
    },
    bnav: { map: 'Map', clients: 'Clients', mesh: 'Mesh', network: 'Network', system: 'System' },
    pages: {
      wizard: ['Setup Wizard', 'Guided Internet, Mesh & Tri-Band Wi-Fi Setup', 'WIZARD'],
      map: ['Network Map', 'Realtime Link & Hardware Overview', 'NETWORK-MAP'],
      clients: ['Clients', 'Connected Devices & Access Control', 'CLIENTS'],
      mesh: ['XRMesh', 'Whole-home unified smart mesh.', 'XRMESH'],
      network: ['Network & Wi-Fi', 'WAN, LAN, Tri-Band Wi-Fi & NAS Control', 'SETTINGS'],
      diag: ['Diagnostics', 'Ping, Traceroute & Controlled Speed Test', 'DIAGNOSTICS'],
      system: ['System & Maintenance', 'Thermal, Password, Time, SSH, Firmware & Power', 'SYSTEM']
    },
    common: {
      showPassword: 'Show password',
      hidePassword: 'Hide password',
      save: 'Save',
      apply: 'Apply',
      cancel: 'Cancel',
      confirm: 'Confirm',
      refresh: 'Refresh',
      iperfTimeout: 'Timed out. Server may still be running',
      apPrevious: 'Saved. Previous AP is still online',
      noEligible: 'No eligible encrypted AP',
      roleFailed: 'Role lookup failed',
      delete: 'Delete',
      add: 'Add',
      start: 'Start',
      stop: 'Stop',
      close: 'Close',
      loading: 'Loading…',
      saved: 'Settings applied',
      failed: 'Operation failed',
      online: 'Online',
      offline: 'Offline',
      enabled: 'Enabled',
      disabled: 'Disabled',
      unknown: 'Unknown',
      wired: 'Wired',
      logout: 'Sign Out',
      themeLight: 'Switch to Light Theme',
      themeDark: 'Switch to Dark Theme',
      language: 'Language',
      sysinfo: 'System Status',
      expandSysinfo: 'Show System Status',
      collapseSysinfo: 'Hide System Status',
      uptime: 'Uptime',
      used: 'Used',
      free: 'Free',
      total: 'Total',
      all: 'All',
      wanUp: 'WAN UP',
      wanDown: 'WAN DOWN',
      settingsLink: 'Settings →',
      notSupported: 'Not supported by current base package'
    },
    auth: {
      firstBoot: 'XR1710G · First-time setup',
      pendingPwd: 'Admin Password Required',
      oobeHead: 'Set Admin Password',
      oobeWelcome: 'Welcome to XR1710G Router',
      oobeSub: 'Set an administrator password before launching the setup wizard',
      oobeBannerTitle: 'Set administrator password to begin',
      oobeBannerBody: 'Join the router Wi-Fi (XR1710G-2G / XR1710G-5G, open at first) or plug into a LAN port, then finish the initial setup. Other management pages unlock afterwards.',
      newPwd: 'New Password',
      confirmPwd: 'Confirm Password',
      curPwd: 'Current Password',
      pwdPlaceholder: 'At least 8 characters',
      oobeBtn: 'Save Password & Continue to Wizard',
      strength: 'Strength',
      ruleLen: 'At least 8 characters (max 128)',
      ruleAscii: 'Printable ASCII digits, letters & symbols',
      ruleNoEdge: 'No leading/trailing spaces or control chars',
      ruleMatch: 'Passwords match',
      loginHead: 'Admin Sign In',
      loginTitle: 'XR1710G Router',
      loginPwd: 'Admin Password',
      loginBtn: 'Sign In',
      wiredTip: 'The admin console is reachable from the home network (LAN ports and the router Wi-Fi) only, never from WAN.',
      wrongPwd: 'Incorrect password. Please try again.',
      rateLimited: 'Too many attempts. Wait 60 seconds.',
      pwSavedRelogin: 'Password updated. Please sign in with your new password.',
      pwLocalNote: 'XR1710G // Stored locally, never uploaded'
    },
    sysinfo: {
      cpu: 'CPU',
      ram: 'RAM',
      ports: 'Ethernet Ports',
      addrs: 'Device Addresses',
      lanIp: 'LAN IP Address',
      lanMac: 'LAN MAC Address',
      mac2g: '2.4 GHz MAC',
      mac5g: '5 GHz MAC',
      mac6g: '6 GHz MAC',
      linked: 'Linked',
      slow: 'Reduced Speed',
      unplugged: 'Unplugged',
      portWan: '10G WAN',
      portLan1: '10G LAN1',
      portLan2: '1G Mgmt',
      portLan3: '1G LAN3'
    },
    thermal: {
      title: 'Thermal & Fan',
      auto: 'Auto',
      quiet: 'Quiet',
      balanced: 'Balanced',
      strong: 'Strong',
      temp: 'Max Temp',
      rpm: 'Fan RPM',
      overheat: 'Thermal protection active (full speed)'
    },
    system: {
      reboot: 'Reboot',
      poweroff: 'Power Off',
      poweroffDesc: 'Power must be reconnected manually to turn the router back on. Continue?',
      rebootDesc: 'Network connections will drop briefly while rebooting. Continue?',
      webTitle: 'Web Console',
      webDisableBtn: 'Disable Web Console',
      webDisableWarn: 'Verifies wired 1G LAN2 SSH key rescue before disabling. Can be re-enabled from SSH menu.',
      sshTitle: 'SSH & Authorized Keys',
      sshWanNever: 'WAN and Wi-Fi are permanently blocked from SSH access; WAN can never reach the admin console either.',
      sshKeyWarn: 'Paste .pub public key only. Private keys and command options are rejected. Last rescue key is protected.',
      fwTitle: 'Firmware Upgrade',
      extensionBlock: "A local extension is installed. Remove it over wired SSH before updating the firmware.",
      fwNotesSafe: 'Release Notes (Plain Text)'
    }
  },
  'zh-TW': {
    appTitle: 'XR1710G 路由器管理後台',
    brandSub: 'TRI-BAND · 10GbE',
    navHeading: '功能導覽',
    nav: {
      wizard: '網路設定精靈',
      map: '網路地圖',
      clients: '用戶端',
      mesh: 'XRMesh智慧組網',
      network: '網路與無線',
      diag: '網路診斷',
      system: '系統設定與維護'
    },
    bnav: { map: '網路地圖', clients: '用戶端', mesh: '組網', network: '網路', system: '系統' },
    pages: {
      wizard: ['網路設定精靈', '分步完成上網、組網與三頻無線設定', '設定精靈'],
      map: ['網路地圖', '連線與裝置即時狀態', '網路地圖'],
      clients: ['用戶端', '線上裝置與連線管理', '用戶端'],
      mesh: ['XRMesh智慧組網', '全屋一張網，智慧互聯。', '智慧組網'],
      network: ['網路與無線', '上網、內網、三頻無線與 NAS 存取限制', '網路設定'],
      diag: ['網路診斷', '連通測試、路由追蹤與受控測速', '網路診斷'],
      system: ['系統設定與維護', '散熱、帳號安全、時區、SSH、韌體升級與電源', '系統維護']
    },
    common: {
      showPassword: '顯示密碼',
      hidePassword: '隱藏密碼',
      save: '儲存設定',
      apply: '立即生效',
      cancel: '取消',
      confirm: '確認',
      refresh: '重新整理',
      iperfTimeout: '等待逾時，伺服器可能仍在執行',
      apPrevious: '已儲存，舊存取點仍在線',
      noEligible: '目前沒有合格的加密存取點',
      roleFailed: '角色查詢失敗',
      delete: '刪除',
      add: '新增',
      start: '開始',
      stop: '停止',
      close: '關閉',
      loading: '讀取中…',
      saved: '設定已儲存生效',
      failed: '操作未完成',
      online: '已連線',
      offline: '未連線',
      enabled: '已開啟',
      disabled: '已關閉',
      unknown: '未知',
      wired: '有線',
      logout: '登出',
      themeLight: '切換至淺色方案',
      themeDark: '切換至深色方案',
      language: '語言',
      sysinfo: '系統資訊',
      expandSysinfo: '展開系統資訊',
      collapseSysinfo: '收起系統資訊',
      uptime: '已運行',
      used: '已使用',
      free: '剩餘',
      total: '總計',
      all: '全部',
      wanUp: '外網已連線',
      wanDown: '外網未連線',
      settingsLink: '設定 →',
      notSupported: '目前底座元件暫不支援此項'
    },
    auth: {
      firstBoot: 'XR1710G · 首次開箱',
      pendingPwd: '待設定管理員密碼',
      oobeHead: '設定管理員密碼',
      oobeWelcome: '歡迎使用 XR1710G 路由器',
      oobeSub: '先設定管理員密碼，再進入網路設定精靈',
      oobeBannerTitle: '首次使用請先設定管理員密碼',
      oobeBannerBody: '請連線路由器的 Wi-Fi（XR1710G-2G / XR1710G-5G，初始無密碼）或以網路線連接 LAN 埠，然後完成初始設定。設定完成前無法進入其他管理功能。',
      newPwd: '新密碼',
      confirmPwd: '確認密碼',
      curPwd: '目前密碼',
      pwdPlaceholder: '至少 8 位',
      oobeBtn: '儲存密碼並進入網路設定精靈',
      strength: '密碼強度',
      ruleLen: '至少 8 位（最長 128 位）',
      ruleAscii: '僅含數字、大小寫字母與常用符號',
      ruleNoEdge: '首尾無空白且不含控制字元',
      ruleMatch: '兩次輸入一致',
      loginHead: '管理員登入',
      loginTitle: 'XR1710G 路由器',
      loginPwd: '管理員密碼',
      loginBtn: '登入',
      wiredTip: '管理後台僅對家庭內網（有線 LAN 埠與本機 Wi-Fi）開放，外網（WAN）無法存取。',
      wrongPwd: '密碼不正確，請重新確認。',
      rateLimited: '嘗試次數過多，請 60 秒後再試。',
      pwSavedRelogin: '管理員密碼已變更，請使用新密碼重新登入。',
      pwLocalNote: 'XR1710G // 密碼僅存於本機，絕不上傳'
    },
    sysinfo: {
      cpu: 'CPU',
      ram: 'RAM 記憶體',
      ports: '乙太網路介面',
      addrs: '本機位址',
      lanIp: '內部網路 IP',
      lanMac: 'LAN MAC 位址',
      mac2g: '2.4 GHz MAC 位址',
      mac5g: '5 GHz MAC 位址',
      mac6g: '6 GHz MAC 位址',
      linked: '已連線',
      slow: '降速提示',
      unplugged: '未插入',
      portWan: '10G 上網埠',
      portLan1: '10G 網埠 1',
      portLan2: '1G 管理埠',
      portLan3: '1G 網埠 3'
    },
    thermal: {
      title: '散熱與風扇',
      auto: '自動',
      quiet: '靜音',
      balanced: '均衡',
      strong: '強冷',
      temp: '最高溫度',
      rpm: '風扇轉速',
      overheat: '過溫保護已介入，風扇全速運行'
    },
    system: {
      reboot: '安全重啟',
      poweroff: '安全關機',
      poweroffDesc: '關閉系統後需重新接通電源才能開機。確認立即關機嗎？',
      rebootDesc: '路由器將重新啟動並短暫中斷網路。確認繼續嗎？',
      webTitle: '網頁管理後台',
      webDisableBtn: '關閉網頁後台',
      webDisableWarn: '關閉前將核對 1G 管理埠（LAN2）有線 SSH 公鑰救援通道。',
      sshTitle: 'SSH 命令列與登入公鑰',
      sshWanNever: '上網埠（WAN）與無線介面永不開放 SSH；WAN 也永遠無法存取管理後台。',
      sshKeyWarn: '僅貼上 .pub 公鑰內容，嚴禁貼上私鑰或命令選項。最後一把救援公鑰受保護不可刪除。',
      fwTitle: '韌體升級',
      extensionBlock: "偵測到本機已安裝本地擴充模組，請先透過有線 SSH 解除安裝，再升級韌體。",
      fwNotesSafe: '更新說明（純文字顯示）'
    }
  }
};

let currentLang = 'zh-CN';

export function initLang() {
  try {
    const saved = localStorage.getItem('xr_lang');
    if (saved && DICT[saved]) currentLang = saved;
  } catch (_) {}
  document.documentElement.lang = currentLang;
  return currentLang;
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (!DICT[lang]) return;
  currentLang = lang;
  document.documentElement.lang = lang;
  try { localStorage.setItem('xr_lang', lang); } catch (_) {}
}

export function t(path, ...values) {
  if (path.startsWith('form.')) {
    const translated = forms[path.slice(5)]?.[{ 'zh-CN': 0, en: 1, 'zh-TW': 2 }[currentLang]];
    return translated?.replace(/\{(\d+)\}/g, (_, n) => String(values[Number(n)] ?? '')) ?? path;
  }
  const parts = path.split('.');
  let cur = DICT[currentLang];
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) cur = cur[p];
    else return path;
  }
  return cur;
}

// Machine error codes (snake_case) map to form.err_<code>; anything else is returned unchanged.
export function errorText(message) {
  if (typeof message !== 'string' || !/^[a-z][a-z0-9_]{1,47}$/.test(message)) return message;
  const text = t('form.err_' + message);
  return text.startsWith('form.') ? message : text;
}

// Fan control state (issue 2): saved preset vs. who actually drives the fan.
// hardware_auto: NCT7802Y Smart Fan IV curve verified at boot (takeover failed, safe);
// hardware_unconfirmed: chip in hardware mode but the boot curve was not confirmed;
// protection: software holds full duty; auto/manual: software control active.
export function fanState(sample, preset) {
  if (!sample) return null;
  const saved = t('form.fanSaved', t('thermal.' + (preset || 'auto')));
  if (sample.mode === 'hardware_unconfirmed' || (sample.mode === 'hardware_auto' && sample.curve !== 'ok'))
    return { tone: 'danger', text: saved + ' · ' + t('form.fanHardwareUnconfirmed') };
  if (sample.mode === 'hardware_auto') return { tone: 'warn', text: saved + ' · ' + t('form.fanHardwareAuto') };
  if (sample.mode === 'protection') return { tone: sample.reason === 'overheat' ? 'danger' : 'warn', text: saved + ' · ' + t('form.fanProtection') };
  if (sample.mode === 'auto' || sample.mode === 'manual') return { tone: 'ok', text: saved + ' · ' + t('form.fanSoftware') };
  return null;
}

// Left label of a hint box: known codes are localized, anything else is shown as given.
export function tagText(tag) {
  if (typeof tag !== 'string' || !tag) return tag;
  const text = t('form.tag_' + tag.replace(/[^A-Za-z0-9]/g, '').toUpperCase());
  return text.startsWith('form.') ? tag : text;
}

// XRMesh role as reported by mesh/role ({role: gateway|leaf|unknown, commissioned}).
// The overview and the XRMesh page use the same wording.
export function meshRoleText(res) {
  if (!res?.ok && res?.data?.role !== 'unknown') return t('common.roleFailed');
  const role = res?.data?.role;
  if (role === 'leaf') return t('form.child');
  if (role === 'gateway') return res.data.commissioned === false ? t('form.meshGatewayOff') : t('form.gateway');
  return t('common.unknown');
}

// A router radio transmits; it is "running", not "connected".
export function radioStatus(band) {
  if (band?.runtime?.reason === 'ap_config_pending') return t('common.apPrevious');
  if (band?.runtime?.running === true) return t('form.radioOn');
  if (band?.enabled === false) return t('common.disabled');
  const reason = {radio_pending: 'form.apPending', radio_unavailable: 'form.apMissing',
    radio_down: 'form.radioDown', ap_not_running: 'form.apStopped'}[band?.runtime?.reason];
  return t(reason || 'common.unknown');
}
