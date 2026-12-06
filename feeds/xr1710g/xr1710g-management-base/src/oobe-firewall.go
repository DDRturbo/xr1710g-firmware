package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"os"
	"reflect"
	"strconv"
	"strings"
	"syscall"
)

// The SSH reachability evaluator treats unknown expressions conservatively as
// denial. OOBE needs proof of a drop for every other interface, including future
// interface names. Compare the two complete input chains to their kernel forms.
func lockOOBEManagement(peer string) (*os.File, error) {
	inactive := refusal("management_firewall_inactive")
	lock, err := os.OpenFile("/var/run/fw4.lock", os.O_RDONLY|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, inactive
	}
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_SH|syscall.LOCK_NB) == nil {
		cfg, err := sshOptions()
		file, readErr := fileBytes(managementRules, 8192, false)
		if err == nil && readErr == nil && string(file) == sshRules(cfg) {
			raw, err := run("/usr/sbin/nft", "-j", "list", "ruleset")
			if err == nil && liveManagementRules(raw, cfg) {
				if oobePeer(peer, oobePorts(oobeBridge, cfg.WebWired)) {
					return lock, nil
				}
				lock.Close()
				if cfg.WebWired {
					return nil, refusal("oobe_wired_required")
				}
				return nil, refusal("oobe_lan_required")
			}
		}
	}
	lock.Close()
	return nil, inactive
}

const oobeBridge = "/sys/class/net/br-lan"

// oobePorts lists the bridge ports first-time setup may come from: lan2/lan3 in
// wired-only web mode, otherwise every br-lan member (wired ports and Wi-Fi APs).
// WAN is not a br-lan member and never qualifies. nil means "deny".
func oobePorts(bridge string, wiredOnly bool) map[uint16]bool {
	var names []string
	if wiredOnly {
		names = []string{"lan2", "lan3"}
	} else {
		entries, err := os.ReadDir(bridge + "/brif")
		if err != nil {
			return nil
		}
		for _, e := range entries {
			names = append(names, e.Name())
		}
	}
	ports := make(map[uint16]bool, len(names))
	for _, name := range names {
		if name == "wan" {
			return nil
		}
		raw, err := os.ReadFile(bridge + "/brif/" + name + "/port_no")
		if os.IsNotExist(err) {
			continue
		}
		port, parseErr := strconv.ParseUint(strings.TrimSpace(string(raw)), 0, 16)
		if err != nil || parseErr != nil || port == 0 || ports[uint16(port)] {
			return nil
		}
		ports[uint16(port)] = true
	}
	if len(ports) == 0 {
		return nil
	}
	return ports
}

// oobePeer proves that the peer's MAC sits behind one of the allowed bridge ports.
func oobePeer(peer string, ports map[uint16]bool) bool {
	ip := net.ParseIP(peer)
	if ports == nil || ip == nil || ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() || ip.Equal(net.IPv4bcast) {
		return false
	}

	// IP.String normalizes IPv4-mapped IPv6 before iproute2 chooses a family.
	raw, err := run("/sbin/ip", "-j", "neigh", "show", "to", ip.String(), "dev", "br-lan")
	if err != nil {
		return false
	}
	mac := oobeNeighbor(raw, ip)
	if mac == nil {
		return false
	}
	fdb, err := os.Open(oobeBridge + "/brforward")
	if err != nil {
		return false
	}
	defer fdb.Close()
	return oobeFDBPort(fdb, mac, ports)
}

func oobeNeighbor(raw string, ip net.IP) net.HardwareAddr {
	var rows []struct {
		Dst, Dev, LLAddr string
		State            []string
	}
	if json.Unmarshal([]byte(raw), &rows) != nil || len(rows) != 1 {
		return nil
	}
	row := rows[0]
	// Some iproute2 versions omit dev when the dump is filtered by device.
	if !ip.Equal(net.ParseIP(row.Dst)) || (row.Dev != "" && row.Dev != "br-lan") || len(row.State) != 1 {
		return nil
	}
	switch row.State[0] {
	case "REACHABLE", "STALE", "DELAY", "PROBE", "PERMANENT":
	default:
		return nil
	}
	mac, err := net.ParseMAC(row.LLAddr)
	if err != nil || len(mac) != 6 || mac.String() != row.LLAddr || mac[0]&1 != 0 || row.LLAddr == "00:00:00:00:00:00" {
		return nil
	}
	return mac
}

func oobeFDBPort(fdb io.Reader, mac net.HardwareAddr, ports map[uint16]bool) bool {
	// Linux UAPI struct __fdb_entry: MAC[0:6], port low[6], local[7], port high[12].
	// Sysfs expects aligned offsets. Read another full record at the size limit
	// so that an oversized table cannot hide a later conflicting port.
	const entrySize, maximum = 16, 1 << 20
	var buf [4096]byte
	var found uint16
	total := 0
	for {
		n, err := fdb.Read(buf[:])
		total += n
		if total > maximum || n%entrySize != 0 {
			return false
		}
		for start := 0; start < n; start += entrySize {
			e := buf[start : start+entrySize]
			if !bytes.Equal(e[:6], mac) || e[7] == 1 {
				continue
			}
			port := uint16(e[6]) | uint16(e[12])<<8
			if e[7] != 0 || !ports[port] || (found != 0 && found != port) {
				return false
			}
			found = port
		}
		if err == io.EOF {
			return found != 0
		}
		if err != nil || n == 0 {
			return false
		}
	}
}

type nftObject = map[string]any

func nftSet(members ...any) nftObject { return nftObject{"set": members} }

func nftMatch(left nftObject, op string, right any) nftObject {
	return nftObject{"match": nftObject{"left": left, "op": op, "right": right}}
}

// Only anonymous sets are unordered. Rule and expression order are significant.
func sameNftValue(actual, expected any) bool {
	switch want := expected.(type) {
	case nftObject:
		got, ok := actual.(nftObject)
		if !ok || len(got) != len(want) {
			return false
		}
		if members, ok := want["set"].([]any); ok {
			values, ok := got["set"].([]any)
			if !ok || len(values) != len(members) {
				return false
			}
			used := make([]bool, len(values))
			for _, m := range members {
				found := false
				for i, v := range values {
					if !used[i] && reflect.DeepEqual(v, m) {
						used[i], found = true, true
						break
					}
				}
				if !found {
					return false
				}
			}
			return true
		}
		for k, v := range want {
			member, ok := got[k]
			if !ok || !sameNftValue(member, v) {
				return false
			}
		}
		return true
	case []any:
		got, ok := actual.([]any)
		if !ok || len(got) != len(want) {
			return false
		}
		for i := range want {
			if !sameNftValue(got[i], want[i]) {
				return false
			}
		}
		return true
	default:
		return reflect.DeepEqual(actual, expected)
	}
}

func liveManagementRules(raw string, cfg sshSettings) bool {
	const table = "xr1710g_management"
	var dump struct{ Nftables []map[string]nftObject }
	if json.Unmarshal([]byte(raw), &dump) != nil {
		return false
	}
	iif := nftObject{"meta": nftObject{"key": "iifname"}}
	ether := nftObject{"payload": nftObject{"protocol": "ether", "field": "type"}}
	tcp := nftObject{"payload": nftObject{"protocol": "tcp", "field": "dport"}}
	wired := nftSet("lan2", "lan3")
	var rescue any = "lan2"
	if cfg.Interface == "lan2_lan3" {
		rescue = wired
	}
	families := nftMatch(ether, "==", nftSet("ip", "ip6"))
	drop := nftObject{"drop": nil}
	bridge := [][]any{}
	if cfg.WebWired {
		bridge = append(bridge, []any{nftMatch(iif, "!=", wired), families, nftMatch(tcp, "==", float64(443)), drop})
	}
	bridge = append(bridge, []any{nftMatch(iif, "!=", rescue), families, nftMatch(tcp, "==", float64(cfg.Port)), drop})
	rules := map[string][][]any{
		"bridge": bridge,
		"inet":   {{nftMatch(iif, "!=", nftSet("lo", "br-lan")), nftMatch(tcp, "==", nftSet(wanPortValues(cfg.Port)...)), drop}},
	}
	for family, expected := range rules {
		name, priority := "local_input", -1
		if family == "bridge" {
			name, priority = "wired_input", -201
		}
		seenTable, seenChain, index := false, false, 0
		for _, entry := range dump.Nftables {
			for kind, obj := range entry {
				if obj["family"] != family || !(obj["table"] == table || kind == "table" && obj["name"] == table) {
					continue
				}
				delete(obj, "handle") // Object handles are assigned by the kernel on each reload.
				switch kind {
				case "table":
					if seenTable || !sameNftValue(obj, nftObject{"family": family, "name": table}) {
						return false
					}
					seenTable = true
				case "chain":
					if seenChain || !sameNftValue(obj, nftObject{"family": family, "table": table, "name": name, "type": "filter",
						"hook": "input", "prio": float64(priority), "policy": "accept"}) {
						return false
					}
					seenChain = true
				case "rule":
					if index >= len(expected) || !sameNftValue(obj, nftObject{"family": family, "table": table, "chain": name, "expr": expected[index]}) {
						return false
					}
					index++
				default:
					return false
				}
			}
		}
		if !seenTable || !seenChain || index != len(expected) {
			return false
		}
	}
	return true
}
