package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rsa"
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/ssh"
)

const keyfile = "/etc/dropbear/authorized_keys"
const managementRules = "/etc/xr1710g/management.nft"

type sshSettings struct {
	Enabled   bool
	Port      int
	Interface string
	Password  bool
	// WebWired limits HTTPS 443 to the wired lan2/lan3 ports. The default (false)
	// admits every br-lan member, Wi-Fi included. WAN never reaches 22 or 443.
	WebWired bool
}

// webIngress maps dropbear.main.xr_web_ingress (” or 'lan', 'wired').
func webIngress(v string) (bool, bool) {
	switch v {
	case "", "lan":
		return false, true
	case "wired":
		return true, true
	}
	return false, false
}
func webIngressName(wired bool) string {
	if wired {
		return "wired"
	}
	return "lan"
}

// baseReservedPorts are the ports the base firmware itself uses: DNS, HTTPS
// management, and the offline release endpoint of the test profile.
var baseReservedPorts = []int{53, 443, 9443}

// basePort accepts the ports the base itself allows for SSH. It is what the
// stored configuration is checked against: a port an extension reserves later
// must not make the existing SSH settings unreadable.
func basePort(n int) bool {
	if n != 22 && (n < 1024 || n > 65535) {
		return false
	}
	for _, p := range baseReservedPorts {
		if n == p {
			return false
		}
	}
	return true
}

// validPort checks a newly submitted SSH port: base rules plus the ports an
// installed extension declared in its root-owned descriptor.
func validPort(n int) bool {
	if !basePort(n) {
		return false
	}
	for _, d := range extensionDescriptors() {
		for _, p := range d.ReservedPorts {
			if n == p {
				return false
			}
		}
	}
	return true
}
func sshOptions() (sshSettings, error) {
	p, e := strconv.Atoi(configValue("dropbear.main.Port"))
	ports := configValue("dropbear.main.xr_ingress")
	if ports == "" {
		ports = "lan2"
	}
	en, pw := configValue("dropbear.main.enable"), configValue("dropbear.main.PasswordAuth")
	web, webOK := webIngress(configValue("dropbear.main.xr_web_ingress"))
	if e != nil || !webOK || !basePort(p) || (ports != "lan2" && ports != "lan2_lan3") || (en != "0" && en != "1") ||
		(pw != "on" && pw != "off") || pw != configValue("dropbear.main.RootPasswordAuth") || configValue("dropbear.main.DirectInterface") != "lan" {
		return sshSettings{}, refusal("ssh_configuration")
	}
	return sshSettings{en == "1", p, ports, pw == "on", web}, nil
}
func publicMeta(line string) (object, error) {
	if len(line) > 8192 || !utf8.ValidString(line) || strings.Contains(line, "PRIVATE KEY") || strings.TrimSpace(line) != line ||
		strings.IndexFunc(line, unicode.IsControl) >= 0 {
		return nil, refusal("invalid_public_key")
	}
	k, n, opts, rest, e := ssh.ParseAuthorizedKey([]byte(line))
	fields := strings.Fields(line)
	if e != nil || len(opts) != 0 || len(rest) != 0 || len(fields) < 2 || fields[0] != k.Type() || len(n) > 160 {
		return nil, refusal("invalid_public_key")
	}
	switch k.Type() {
	case ssh.KeyAlgoED25519:
		v := k.(ssh.CryptoPublicKey).CryptoPublicKey().(ed25519.PublicKey)
		if bytes.Equal(v, make([]byte, 32)) {
			return nil, refusal("invalid_public_key")
		}
	case ssh.KeyAlgoRSA:
		v := k.(ssh.CryptoPublicKey).CryptoPublicKey().(*rsa.PublicKey)
		if v.N.BitLen() < 2048 || v.E < 3 || v.E%2 == 0 {
			return nil, refusal("invalid_public_key")
		}
	case ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521, ssh.KeyAlgoSKED25519, ssh.KeyAlgoSKECDSA256:
	default:
		return nil, refusal("invalid_public_key")
	}
	fp := ssh.FingerprintSHA256(k)
	return object{"id": fp, "fingerprint": fp, "comment": n, "type": k.Type()}, nil
}
func publicLines() ([]string, []object, error) {
	b, e := fileBytes(keyfile, 131072, false)
	if os.IsNotExist(e) {
		return nil, []object{}, nil
	}
	if e != nil {
		return nil, nil, refusal("unsafe_authorized_keys")
	}
	lines := strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
	keys := []object{}
	for _, line := range lines {
		if v, err := publicMeta(line); err == nil {
			keys = append(keys, v)
		}
	}
	return lines, keys, nil
}
func sshRules(s sshSettings) string {
	wired := "{ \"lan2\", \"lan3\" }"
	if s.Interface == "lan2" {
		wired = "\"lan2\""
	}
	// The inet rule keeps WAN (and anything outside br-lan) away from 22 and 443 in
	// every mode. The bridge rules narrow br-lan members further: SSH always, and
	// HTTPS only in wired-only web mode.
	web := ""
	if s.WebWired {
		web = " iifname != { \"lan2\", \"lan3\" } ether type { ip, ip6 } meta l4proto tcp th dport 443 drop\n"
	}
	return fmt.Sprintf("destroy table bridge xr1710g_management\ntable bridge xr1710g_management {\n chain wired_input {\n type filter hook input priority filter - 1; policy accept;\n%s iifname != %s ether type { ip, ip6 } meta l4proto tcp th dport %d drop\n }\n}\ndestroy table inet xr1710g_management\ntable inet xr1710g_management {\n chain local_input {\n type filter hook input priority filter - 1; policy accept;\n iifname != { \"lo\", \"br-lan\" } tcp dport %s drop\n }\n}\n", web, wired, s.Port, wanPorts(s.Port))
}

// wanPorts is the set WAN never reaches: 22 and 443 always, plus a moved SSH port.
func wanPortList(ports ...int) []int {
	seen := map[int]bool{22: true, 443: true}
	list := []int{22}
	for _, p := range ports {
		if !seen[p] {
			seen[p] = true
			list = append(list, p)
		}
	}
	return append(list, 443)
}
func wanPorts(ports ...int) string {
	parts := []string{}
	for _, p := range wanPortList(ports...) {
		parts = append(parts, strconv.Itoa(p))
	}
	return "{ " + strings.Join(parts, ", ") + " }"
}

// wanPortValues is the same set as nft -j reports it (JSON numbers).
func wanPortValues(port int) []any {
	out := []any{}
	for _, p := range wanPortList(port) {
		out = append(out, float64(p))
	}
	return out
}

// legacyRules is the rendering before 22 was pinned in the WAN set: accepted as the
// current state once, so an owner who moved SSH can still change settings.
func legacyRules(s sshSettings) string {
	return strings.Replace(sshRules(s), "tcp dport "+wanPorts(s.Port)+" drop", fmt.Sprintf("tcp dport { %d, 443 } drop", s.Port), 1)
}
func reservedListener(port int) bool {
	ss, e := listeners()
	if e != nil {
		return true
	}
	want := fmt.Sprintf("%04X", port)
	for _, s := range ss {
		if s.port == want {
			return true
		}
	}
	return false
}
func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}
func boolNum(b bool) string {
	if b {
		return "1"
	}
	return "0"
}
func webReady() bool {
	// Use the same implementation as xr1710g.web status. Calling back into the
	// single-threaded uhttpd request handler or rpcd's own plugin would deadlock.
	s := state()
	return s["enabled"] == true && s["tls"] == true && webSockets(true)
}
func sshAPI(op string, raw []byte) (object, error) {
	cfgLock, e := lockedDir("/etc/config")
	if e != nil {
		return nil, e
	}
	defer cfgLock.Close()
	keyLock, e := lockedDir("/etc/dropbear")
	if e != nil {
		return nil, e
	}
	defer keyLock.Close()
	s, e := sshOptions()
	if e != nil {
		return nil, e
	}
	if !configMatches("dropbear", false) {
		return nil, refusal("ssh_configuration")
	}
	lines, keys, e := publicLines()
	if e != nil {
		return nil, e
	}
	switch op {
	case "status":
		if strictJSON(raw, &struct{}{}) != nil {
			return nil, refusal("invalid_argument")
		}
		ss, _ := listeners()
		return object{"enabled": s.Enabled, "listening": rescueListener(ss), "port": s.Port, "interface": s.Interface, "web_ingress": webIngressName(s.WebWired),
			"password_auth": s.Password, "keys": keys, "https_online": webReady()}, nil
	case "key_add":
		var q struct {
			Key string `json:"public_key"`
		}
		if strictJSON(raw, &q) != nil {
			return nil, refusal("invalid_argument")
		}
		meta, e := publicMeta(q.Key)
		if e != nil {
			return nil, e
		}
		for _, k := range keys {
			if k["id"] == meta["id"] {
				return nil, refusal("duplicate_key")
			}
		}
		if len(keys) >= 128 {
			return nil, refusal("key_limit")
		}
		next := strings.TrimSuffix(strings.Join(lines, "\n"), "\n")
		if next != "" {
			next += "\n"
		}
		next += q.Key + "\n"
		if len(next) > 131072 {
			return nil, refusal("key_limit")
		}
		return meta, atomicFile(keyfile, []byte(next), 0600)
	case "key_delete":
		var q struct{ ID string }
		if strictJSON(raw, &q) != nil || q.ID == "" {
			return nil, refusal("invalid_argument")
		}
		kept := []string{}
		found := false
		left := 0
		for _, line := range lines {
			k, err := publicMeta(line)
			if err == nil {
				if k["id"] == q.ID {
					found = true
					continue
				}
				left++
			}
			kept = append(kept, line)
		}
		if !found {
			return nil, refusal("unknown_key")
		}
		if left == 0 {
			return nil, refusal("last_rescue_key")
		}
		return object{"deleted": true}, atomicFile(keyfile, []byte(strings.Join(kept, "\n")+"\n"), 0600)
	case "web_ingress":
		// Web management scope is independent of SSH keys: home users without a
		// rescue key must still be able to restrict (or reopen) HTTPS to wired ports.
		var q struct {
			Web string `json:"web_ingress"`
		}
		if strictJSON(raw, &q) != nil || q.Web == "" {
			return nil, refusal("invalid_argument")
		}
		wired, ok := webIngress(q.Web)
		if !ok {
			return nil, refusal("invalid_argument")
		}
		if wired == s.WebWired {
			return object{"updated": false, "web_ingress": q.Web}, nil
		}
		next := s
		next.WebWired = wired
		if e = applySSH(s, next); e != nil {
			return nil, e
		}
		return object{"updated": true, "web_ingress": q.Web}, nil
	case "config":
		var q struct {
			Enabled   *bool
			Port      *int
			Interface string
			Password  *bool  `json:"password_auth"`
			Web       string `json:"web_ingress"`
		}
		if strictJSON(raw, &q) != nil || q.Enabled == nil || q.Port == nil || q.Password == nil || !basePort(*q.Port) ||
			(q.Interface != "lan2" && q.Interface != "lan2_lan3") {
			return nil, refusal("invalid_ssh_configuration")
		}
		if !*q.Enabled && !webReady() {
			return nil, refusal("web_management_required")
		}
		if (*q.Enabled || !*q.Password) && len(keys) == 0 {
			return nil, refusal("rescue_public_key")
		}
		// Only a changed port is checked against extension reservations and
		// live listeners, so keeping the current port always stays possible.
		if *q.Port != s.Port && (!validPort(*q.Port) || reservedListener(*q.Port)) {
			return nil, refusal("port_conflict")
		}
		webWired, ok := webIngress(q.Web)
		if !ok {
			return nil, refusal("invalid_ssh_configuration")
		}
		if q.Web == "" {
			webWired = s.WebWired // older clients keep the current web ingress
		}
		next := sshSettings{*q.Enabled, *q.Port, q.Interface, *q.Password, webWired}
		if e = applySSH(s, next); e != nil {
			return nil, e
		}
		return object{"updated": true}, nil
	}
	return nil, refusal("invalid_argument")
}
func applySSH(old, next sshSettings) error {
	roleLock, e := lockedDir("/etc/xrmesh-switch")
	if e != nil {
		return e
	}
	defer roleLock.Close()
	const meshDir = "/var/run/xr1710g-mesh"
	if e := os.Mkdir(meshDir, 0700); e != nil && !os.IsExist(e) {
		return e
	}
	st, e := os.Lstat(meshDir)
	if e != nil || !st.IsDir() || st.Mode().Perm() != 0700 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return refusal("unsafe_directory")
	}
	mesh, e := os.OpenFile(meshDir+"/lock", os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return e
	}
	defer mesh.Close()
	if syscall.Flock(int(mesh.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return refusal("busy")
	}
	// Stop the previous listener before changing ingress rules. Leave HTTPS intact.
	for _, pkg := range []string{"dropbear", "firewall"} {
		v, e := run("/sbin/uci", "changes", pkg)
		if e != nil || v != "" {
			return refusal("config_busy")
		}
	}
	f, e := os.OpenFile("/var/run/fw4.lock", os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return refusal("busy")
	}
	paths := []string{"/etc/config/dropbear", "/etc/config/firewall", managementRules}
	before := [][]byte{}
	for _, p := range paths {
		b, e := fileBytes(p, 131072, false)
		if e != nil {
			return e
		}
		before = append(before, b)
	}
	if string(before[2]) != sshRules(old) && string(before[2]) != legacyRules(old) {
		return refusal("management_rules_changed")
	}
	work, e := os.MkdirTemp("/tmp", "xrssh")
	if e != nil {
		return e
	}
	defer os.RemoveAll(work)
	if e = os.Mkdir(work+"/delta", 0700); e != nil {
		return e
	}
	rules := []byte(sshRules(next))
	if e = os.WriteFile(work+"/rules", rules, 0600); e != nil {
		return e
	}
	if _, e = run("/usr/sbin/nft", "-c", "-f", work+"/rules"); e != nil {
		return refusal("firewall_rejected")
	}
	interim := rules
	if old.Port != next.Port {
		both := fmt.Sprintf("{ %d, %d }", old.Port, next.Port)
		strict := next
		strict.Interface = "lan2"
		guard := strings.Replace(sshRules(strict), fmt.Sprintf("th dport %d drop", next.Port), "th dport "+both+" drop", 1)
		guard = strings.Replace(guard, "tcp dport "+wanPorts(next.Port)+" drop", "tcp dport "+wanPorts(old.Port, next.Port)+" drop", 1)
		interim = []byte(guard)
		if e = os.WriteFile(work+"/interim", interim, 0600); e != nil {
			return e
		}
		if _, e = run("/usr/sbin/nft", "-c", "-f", work+"/interim"); e != nil {
			return refusal("firewall_rejected")
		}
	}
	// Render libuci updates against private, differently named packages.
	render := func(alias string, src []byte, entries []string) ([]byte, error) {
		if e := os.WriteFile(work+"/"+alias, src, 0600); e != nil {
			return nil, e
		}
		args := []string{"-q", "-c", work, "-C", "/dev/null", "-t", work + "/delta"}
		for _, v := range entries {
			if _, e := run("/sbin/uci", append(args, "set", alias+"."+v)...); e != nil {
				return nil, e
			}
		}
		if _, e := run("/sbin/uci", append(args, "commit", alias)...); e != nil {
			return nil, e
		}
		return os.ReadFile(work + "/" + alias)
	}
	drop, e := render("xrdb", before[0], []string{"main.enable=" + boolNum(next.Enabled), "main.Port=" + strconv.Itoa(next.Port), "main.xr_ingress=" + next.Interface,
		"main.PasswordAuth=" + onOff(next.Password), "main.RootPasswordAuth=" + onOff(next.Password), "main.xr_web_ingress=" + webIngressName(next.WebWired)})
	if e != nil {
		return e
	}
	fw, e := render("xrfw", before[1], []string{"xr1710g_rescue.dest_port=" + strconv.Itoa(next.Port)})
	if e != nil {
		return e
	}
	service := "/etc/init.d/dropbear"
	if _, e = run(service, "stop"); e != nil {
		return refusal("ssh_stop_failed")
	}
	wait := func(port int, on bool) bool {
		for i := 0; i < 35; i++ {
			if reservedListener(port) == on {
				return true
			}
			time.Sleep(100 * time.Millisecond)
		}
		return false
	}
	install := func(s sshSettings, data [][]byte) bool {
		// Protect both old and new ports across an interruption between persistent files.
		if atomicFile(managementRules, interim, 0600) != nil {
			return false
		}
		if _, e := run("/usr/sbin/nft", "-f", managementRules); e != nil {
			return false
		}
		for i, b := range data {
			if atomicFile(paths[i], b, 0600) != nil {
				return false
			}
		}
		if _, e := run("/usr/sbin/nft", "-f", managementRules); e != nil {
			return false
		}
		// fw4 owns its own lock. Keep the management table effective throughout reload.
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		if _, e := run("/sbin/fw4", "reload"); e != nil {
			return false
		}
		op := "disable"
		if s.Enabled {
			op = "enable"
		}
		if _, e := run(service, op); e != nil {
			return false
		}
		if s.Enabled {
			if _, e := run(service, "start"); e != nil {
				return false
			}
		}
		if !wait(s.Port, s.Enabled) {
			return false
		}
		if s.Enabled {
			sockets, err := listeners()
			return err == nil && rescueListener(sockets)
		}
		return true
	}
	if wait(old.Port, false) && install(next, [][]byte{drop, fw, rules}) {
		return nil
	}
	// install releases fw4.lock before reloading. Reacquire it before publishing the preimage.
	if e := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); e != nil {
		return refusal("ssh_recovery_required")
	}
	run(service, "stop")
	if !install(old, before) {
		return refusal("ssh_recovery_required")
	}
	return refusal("ssh_apply_failed")
}
