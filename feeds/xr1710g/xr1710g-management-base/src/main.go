package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type object = map[string]any

const sessionDir = "/var/run/xr1710g-web"
const initWeb = "/etc/init.d/uhttpd"
const defaults = "/rom/usr/share/xr1710g/defaults"

func run(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	b, e := exec.CommandContext(ctx, name, args...).Output()
	return strings.TrimSpace(string(b)), e
}
func busCall(obj, method string, req object) (object, error) {
	body, e := json.Marshal(req)
	if e != nil {
		return nil, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/libexec/xr1710g-bus", obj, method)
	cmd.Stdin = bytes.NewReader(body)
	b, e := cmd.Output()
	if e != nil {
		return nil, e
	}
	var out object
	e = json.Unmarshal(b, &out)
	return out, e
}
func configValue(name string) string { s, _ := run("/sbin/uci", "-q", "get", name); return s }
func fileText(name string) string {
	s, e := os.ReadFile(name)
	if e != nil {
		return ""
	}
	return strings.TrimSpace(string(s))
}
func certificatePaths(cert, key string) bool {
	if cert == key {
		return false
	}
	for _, path := range []string{cert, key} {
		if path == "" || filepath.Clean(path) != path || !strings.HasPrefix(path, "/etc/") {
			return false
		}
		real, e := filepath.EvalSymlinks(path)
		if e != nil || real != path {
			return false
		}
		st, e := os.Stat(path)
		if e != nil || !st.Mode().IsRegular() || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Mode().Perm()&0022 != 0 {
			return false
		}
		if path == key && st.Mode().Perm()&0077 != 0 {
			return false
		}
		for d := filepath.Dir(path); d != "/"; d = filepath.Dir(d) {
			st, e = os.Lstat(d)
			if e != nil || !st.IsDir() || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Mode().Perm()&0022 != 0 {
				return false
			}
		}
	}
	return true
}

func tlsAddresses(entries []string) bool {
	if len(entries) == 0 || len(entries) > 8 {
		return false
	}
	seen := map[string]bool{}
	external := false
	for _, entry := range entries {
		host, port, e := net.SplitHostPort(entry)
		ip := net.ParseIP(host)
		if e != nil || port != "443" || ip == nil || seen[entry] || !(ip.IsPrivate() || ip.IsLoopback() || ip.IsUnspecified()) {
			return false
		}
		seen[entry] = true
		external = external || !ip.IsLoopback()
	}
	return external
}
func staticWebConfig(text string) string {
	var lines []string
	inMain := false
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "config ") {
			inMain = line == "config uhttpd 'main'"
		}
		if inMain && strings.HasPrefix(strings.TrimSpace(line), "list listen_https ") {
			continue
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}
func configMatches(name string, skipState bool) bool {
	a, e := run("/sbin/uci", "-q", "export", name)
	b, f := run("/sbin/uci", "-q", "-c", defaults, "-C", "/dev/null", "-t", "/dev/null", "export", name)
	if e != nil || f != nil {
		return false
	}
	if skipState {
		if !tlsAddresses(strings.Fields(configValue("uhttpd.main.listen_https"))) {
			return false
		}
		a, b = staticWebConfig(a), staticWebConfig(b)
		a = strings.Replace(a, "option enabled '0'", "option enabled '1'", 1)
		cert, key := configValue("uhttpd.main.cert"), configValue("uhttpd.main.key")
		if cert != "/etc/uhttpd.crt" || key != "/etc/uhttpd.key" {
			if !certificatePaths(cert, key) {
				return false
			}
			a = strings.Replace(a, "option cert '"+cert+"'", "option cert '/etc/uhttpd.crt'", 1)
			a = strings.Replace(a, "option key '"+key+"'", "option key '/etc/uhttpd.key'", 1)
		}
	}
	if name == "uhttpd" || name == "rpcd" {
		// T5's provisioner raises precisely these timeouts.
		field := "script_timeout"
		if name == "rpcd" {
			field = "timeout"
		}
		key := map[string]string{"uhttpd": "uhttpd.main.script_timeout", "rpcd": "rpcd.@rpcd[0].timeout"}[name]
		expected, err := run("/sbin/uci", "-q", "-c", defaults, "-C", "/dev/null", "-t", "/dev/null", "get", key)
		if err != nil || configValue(key) != "180" {
			return false
		}
		a = strings.Replace(a, "option "+field+" '180'", "option "+field+" '"+expected+"'", 1)
	}
	if name == "dropbear" {
		s, e := sshOptions()
		if e != nil {
			return false
		}
		a = strings.Replace(a, "option Port '"+strconv.Itoa(s.Port)+"'", "option Port '22'", 1)
		a = strings.Replace(a, "option enable '"+boolNum(s.Enabled)+"'", "option enable '1'", 1)
		for _, field := range []string{"PasswordAuth", "RootPasswordAuth"} {
			a = strings.Replace(a, "option "+field+" '"+onOff(s.Password)+"'", "option "+field+" 'off'", 1)
		}
		a = strings.Replace(a, "\n\toption xr_ingress '"+s.Interface+"'", "", 1)
		a = strings.Replace(a, "\n\toption xr_web_ingress '"+webIngressName(s.WebWired)+"'", "", 1)
		// UCI may append a migrated option to the end of the single main section.
		// Compare the full option set while keeping the section and all values pinned.
		first := "package dropbear\n\nconfig dropbear 'main'\n"
		if !strings.HasPrefix(a, first) || !strings.HasPrefix(b, first) {
			return false
		}
		options := func(raw string) string {
			lines := strings.Split(strings.TrimPrefix(raw, first), "\n")
			sort.Strings(lines)
			return strings.Join(lines, "\n")
		}
		return options(a) == options(b)
	}
	return a == b
}
func rootAccountUsable() bool {
	var shell string
	for _, row := range strings.Split(fileText("/etc/passwd"), "\n") {
		v := strings.Split(row, ":")
		if len(v) == 7 && v[0] == "root" && v[2] == "0" && v[3] == "0" {
			shell = v[6]
			break
		}
	}
	if shell != "/bin/ash" && shell != "/bin/sh" {
		return false
	}
	st, e := os.Stat(shell)
	if e != nil || st.Mode().Perm()&0111 == 0 {
		return false
	}
	for _, row := range strings.Split(fileText("/etc/shadow"), "\n") {
		v := strings.Split(row, ":")
		if len(v) >= 2 && v[0] == "root" {
			return !strings.HasPrefix(v[1], "!") && !strings.HasPrefix(v[1], "*")
		}
	}
	return false
}

func validKeys() bool { _, keys, e := publicLines(); return e == nil && len(keys) > 0 }

type socket struct{ port, inode, address string }

func listeners() ([]socket, error) {
	var result []socket
	for _, f := range []string{"tcp", "tcp6"} {
		b, e := os.ReadFile("/proc/net/" + f)
		if e != nil {
			return nil, e
		}
		for _, row := range strings.Split(string(b), "\n") {
			v := strings.Fields(row)
			if len(v) > 9 && v[3] == "0A" {
				a, p, ok := strings.Cut(v[1], ":")
				if !ok {
					return nil, errors.New("socket_format")
				}
				result = append(result, socket{p, v[9], a})
			}
		}
	}
	return result, nil
}
func held(pid int, exe string) map[string]bool {
	out := map[string]bool{}
	dir := fmt.Sprintf("/proc/%d", pid)
	a, e := os.Stat(dir + "/exe")
	b, f := os.Stat(exe)
	if e != nil || f != nil || !os.SameFile(a, b) {
		return out
	}
	entries, _ := os.ReadDir(dir + "/fd")
	for _, entry := range entries {
		p, _ := os.Readlink(dir + "/fd/" + entry.Name())
		out[p] = true
	}
	return out
}
func rescueListener(sockets []socket) bool {
	pid, e := strconv.Atoi(fileText("/var/run/dropbear.main.pid"))
	if e != nil || pid < 2 {
		return false
	}
	args, e := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	if e != nil {
		return false
	}
	// DirectInterface=lan resolves to SO_BINDTODEVICE br-lan in the locked init.
	argv := strings.Split(strings.TrimSuffix(string(args), "\x00"), "\x00")
	flags := map[string]bool{}
	options := map[string]string{}
	for i := 1; i < len(argv); i++ {
		switch argv[i] {
		case "-F", "-s", "-g", "-j", "-k", "-E":
			flags[argv[i]] = true
		case "-P", "-l", "-p", "-W", "-K", "-T":
			if i+1 >= len(argv) {
				return false
			}
			options[argv[i]] = argv[i+1]
			i++
		default:
			return false
		}
	}
	cfg, e := sshOptions()
	if e != nil || !cfg.Enabled || flags["-s"] == cfg.Password || flags["-g"] == cfg.Password || options["-l"] != "br-lan" || options["-p"] != strconv.Itoa(cfg.Port) {
		return false
	}
	owned := held(pid, "/usr/sbin/dropbear")
	for _, s := range sockets {
		if s.port == fmt.Sprintf("%04X", cfg.Port) && s.address == "00000000" && owned["socket:["+s.inode+"]"] {
			return true
		}
	}
	return false
}
func lanReady() bool {
	if configValue("network.lan.device") != "br-lan" || configValue("network.lan.proto") != "static" || configValue("network.lan.auto") == "0" || configValue("network.lan.disabled") == "1" {
		return false
	}
	var found bool
	for i := 0; i < 32; i++ {
		key := fmt.Sprintf("network.@device[%d]", i)
		if configValue(key+".name") != "br-lan" {
			continue
		}
		ports := strings.Fields(configValue(key + ".ports"))
		for _, port := range ports {
			if port == "lan2" && configValue(key+".type") == "bridge" {
				found = true
			}
		}
		break
	}
	if !found {
		return false
	}
	master, e := filepath.EvalSymlinks("/sys/class/net/lan2/master")
	if e != nil || filepath.Base(master) != "br-lan" || fileText("/sys/class/net/lan2/carrier") != "1" || fileText("/sys/class/net/lan2/brport/state") != "3" || fileText("/sys/class/net/br-lan/bridge/vlan_filtering") != "0" {
		return false
	}
	n, e := net.InterfaceByName("br-lan")
	if e != nil || n.Flags&net.FlagUp == 0 {
		return false
	}
	addrs, e := n.Addrs()
	if e != nil {
		return false
	}
	want := configValue("network.lan.ipaddr")
	if !strings.Contains(want, "/") {
		m := net.ParseIP(configValue("network.lan.netmask")).To4()
		ones, _ := net.IPMask(m).Size()
		if ones == 0 {
			return false
		}
		want += fmt.Sprintf("/%d", ones)
	}
	for _, a := range addrs {
		if a.String() == want {
			return true
		}
	}
	return false
}
func preflight(s []socket) error {
	for _, pkg := range []string{"network", "dropbear"} {
		if changes, e := run("/sbin/uci", "changes", pkg); e != nil || changes != "" {
			return errors.New("ssh_configuration")
		}
	}
	cfg, err := sshOptions()
	if err != nil || !cfg.Enabled || cfg.Password || !configMatches("dropbear", false) {
		return errors.New("ssh_configuration")
	}
	if _, e := run("/etc/init.d/dropbear", "enabled"); e != nil {
		return errors.New("ssh_boot_disabled")
	}
	if !rootAccountUsable() {
		return errors.New("ssh_configuration")
	}
	if !validKeys() {
		return errors.New("rescue_public_key")
	}
	if !rescueListener(s) {
		return errors.New("ssh_listener")
	}
	if !lanReady() {
		return errors.New("lan2_unavailable")
	}
	if !firewallReady() {
		return errors.New("lan2_firewall")
	}
	return nil
}
func webSockets(want bool) bool {
	ss, e := listeners()
	if e != nil {
		return false
	}
	seen := false
	for _, s := range ss {
		if s.port == "0050" {
			return false
		}
		if s.port == "01BB" {
			seen = true
		}
	}
	return seen == want
}

// Pin the public certificate configured for this listener. Only addresses
// validated by tlsAddresses are dialled, and the private key is never opened.
func tlsReady() bool {
	if !webSockets(true) {
		return false
	}
	entries := strings.Fields(configValue("uhttpd.main.listen_https"))
	if !tlsAddresses(entries) {
		return false
	}
	raw, e := os.ReadFile(configValue("uhttpd.main.cert"))
	if e != nil {
		return false
	}
	if block, _ := pem.Decode(raw); block != nil {
		raw = block.Bytes
	}
	cert, e := x509.ParseCertificate(raw)
	if e != nil {
		return false
	}
	name := ""
	if len(cert.DNSNames) > 0 {
		name = cert.DNSNames[0]
		if strings.HasPrefix(name, "*.") {
			name = "router" + name[1:]
		}
	}
	if name == "" && len(cert.IPAddresses) > 0 {
		name = cert.IPAddresses[0].String()
	}
	if name == "" {
		return false
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	for _, entry := range entries {
		host, port, _ := net.SplitHostPort(entry)
		if host == "0.0.0.0" {
			host = "127.0.0.1"
		} else if host == "::" {
			host = "::1"
		}
		conn, e := tls.DialWithDialer(&net.Dialer{Timeout: time.Second}, "tcp", net.JoinHostPort(host, port), &tls.Config{RootCAs: pool, ServerName: name, MinVersion: tls.VersionTLS12})
		if e != nil {
			continue
		}
		peer := conn.ConnectionState().PeerCertificates
		conn.Close()
		if len(peer) > 0 && bytes.Equal(peer[0].Raw, cert.Raw) {
			return true
		}
	}
	return false
}

func state() object {
	_, enabled := run(initWeb, "enabled")
	return object{"ok": true, "enabled": enabled == nil && configValue("uhttpd.main.enabled") == "1", "tls": tlsReady()}
}
func toggle(arg string) error {
	if os.Geteuid() != 0 {
		return errors.New("root_required")
	}
	lock, e := os.Open("/etc/config")
	if e != nil {
		return e
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return errors.New("busy")
	}
	if !cleanManagementChanges() {
		return errors.New("management_configuration_pending")
	}
	on := arg == "enable"
	before := configValue("uhttpd.main.enabled")
	if (before != "1" && before != "0") || !configMatches("uhttpd", true) || !configMatches("rpcd", false) {
		return errors.New("management_configuration")
	}
	ss, e := listeners()
	if e != nil {
		return e
	}
	if !on {
		if e = preflight(ss); e != nil {
			return e
		}
	}
	// Confirm 443 belongs to uhttpd and reject an unrelated listener before any write.
	list, e := busCall("service", "list", object{"name": "uhttpd"})
	if e != nil {
		return e
	}
	service, _ := list["uhttpd"].(map[string]any)
	instances, _ := service["instances"].(map[string]any)
	owners := map[string]bool{}
	for _, v := range instances {
		i, _ := v.(map[string]any)
		pid, _ := i["pid"].(float64)
		for fd := range held(int(pid), "/usr/sbin/uhttpd") {
			owners[fd] = true
		}
	}
	for _, s := range ss {
		if s.port == "0050" || (s.port == "01BB" && !owners["socket:["+s.inode+"]"]) {
			return errors.New("foreign_listener")
		}
	}
	if !on && before == "0" && webSockets(false) {
		return nil
	}
	prevAuto := false
	if _, e = run(initWeb, "enabled"); e == nil {
		prevAuto = true
	}
	applyService := func(enable, active bool) error {
		boot, live := "disable", "stop"
		if enable {
			boot = "enable"
		}
		if active {
			live = "restart"
		}
		for _, call := range [][]string{{initWeb, boot}, {initWeb, live}} {
			if _, e := run(call[0], call[1:]...); e != nil {
				return e
			}
		}
		return nil
	}
	previousLive := webSockets(true)
	if on && before == "1" && prevAuto && tlsReady() {
		return nil
	}
	value := "0"
	if on {
		value = "1"
	}
	original, e := os.ReadFile(webConfig)
	if e != nil || len(original) > 65536 {
		return errors.New("management_configuration")
	}
	next, e := renderWebState(original, value)
	if e != nil {
		return e
	}
	if !cleanManagementChanges() {
		return errors.New("management_configuration_pending")
	}
	if e = replaceWebConfig(original, next); e != nil {
		return e
	}
	dispatched := false
	if e = lock.Sync(); e == nil && cleanManagementChanges() && configMatches("uhttpd", true) {
		dispatched = true
		if applyService(on, on) == nil {
			for i := 0; i < 40; i++ {
				if webSockets(on) && (!on || tlsReady()) {
					if !on {
						os.Remove(sessionDir + "/session")
					}
					return nil
				}
				time.Sleep(100 * time.Millisecond)
			}
		}
	}
	if replaceWebConfig(next, original) != nil || lock.Sync() != nil {
		return errors.New("web_recovery_failed")
	}
	// A conflict detected before dispatch must not reload a running service.
	if dispatched && (!cleanManagementChanges() || applyService(prevAuto, previousLive) != nil) {
		return errors.New("web_recovery_failed")
	}
	if configValue("uhttpd.main.enabled") != before {
		return errors.New("web_recovery_failed")
	}
	_, bootErr := run(initWeb, "enabled")
	if (bootErr == nil) != prevAuto {
		return errors.New("web_recovery_failed")
	}
	deadline := time.Now().Add(4 * time.Second)
	for !webSockets(previousLive) && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if !webSockets(previousLive) {
		return errors.New("web_recovery_failed")
	}
	return errors.New("web_state_unconfirmed")
}
func main() {
	if extensionWorker() {
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "clock" {
		var t syscall.Timex
		v, e := syscall.Adjtimex(&t)
		var sync any
		if e == nil {
			sync = (v != 5 && t.Status&0x0040 == 0)
		}
		json.NewEncoder(os.Stdout).Encode(object{"synchronized": sync})
		return
	}
	if len(os.Args) == 4 && os.Args[1] == "api" {
		apiDispatch(os.Args[2], os.Args[3])
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "render-ssh-rules" {
		s, err := sshOptions()
		if err != nil || !configMatches("dropbear", false) {
			os.Exit(1)
		}
		fmt.Print(sshRules(s))
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "management-rules" {
		s, e := sshOptions()
		b, err := fileBytes(managementRules, 8192, false)
		if e != nil || err != nil || string(b) != sshRules(s) {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 2 && os.Args[1] == "tls-addresses" {
		if !tlsAddresses(os.Args[2:]) {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 4 && os.Args[1] == "cert-paths" {
		if !certificatePaths(os.Args[2], os.Args[3]) {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	switch op := os.Args[1]; op {
	case "rescue-listener":
		s, err := listeners()
		if os.Geteuid() != 0 || err != nil || !rescueListener(s) {
			os.Exit(1)
		}
	case "status":
		json.NewEncoder(os.Stdout).Encode(state())
	case "disable", "enable":
		if err := toggle(op); err != nil {
			json.NewEncoder(os.Stdout).Encode(object{"ok": false, "error": err.Error()})
			os.Exit(1)
		}
		json.NewEncoder(os.Stdout).Encode(state())
	default:
		os.Exit(2)
	}
}
