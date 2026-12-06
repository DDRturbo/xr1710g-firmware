package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Owner decision (public release): HTTPS 443 from the whole br-lan (Wi-Fi
// included) by default, optional wired-only mode; SSH stays wired; WAN never
// reaches 22 or 443.

func TestWebIngressParsing(t *testing.T) {
	for v, want := range map[string]bool{"": false, "lan": false, "wired": true} {
		got, ok := webIngress(v)
		if !ok || got != want {
			t.Fatalf("%q -> %v %v", v, got, ok)
		}
	}
	if _, ok := webIngress("wan"); ok {
		t.Fatal("unknown ingress accepted")
	}
}

func TestDefaultRulesMatchShippedFile(t *testing.T) {
	shipped, err := os.ReadFile("../files/etc/xr1710g/management.nft")
	if err != nil {
		t.Fatal(err)
	}
	if got := sshRules(sshSettings{true, 22, "lan2", false, false}); got != string(shipped) {
		t.Fatalf("shipped management.nft differs from the default rendering:\n%s", got)
	}
}

func TestRulesPerMode(t *testing.T) {
	lan := sshRules(sshSettings{true, 22, "lan2", false, false})
	wired := sshRules(sshSettings{true, 22, "lan2", false, true})
	inet := `iifname != { "lo", "br-lan" } tcp dport { 22, 443 } drop`
	ssh := `iifname != "lan2" ether type { ip, ip6 } meta l4proto tcp th dport 22 drop`
	web := `iifname != { "lan2", "lan3" } ether type { ip, ip6 } meta l4proto tcp th dport 443 drop`
	for name, r := range map[string]string{"lan": lan, "wired": wired} {
		if !strings.Contains(r, inet) {
			t.Fatalf("%s: WAN guard for 22/443 missing", name)
		}
		if !strings.Contains(r, ssh) {
			t.Fatalf("%s: SSH must stay wired lan2", name)
		}
		if strings.Contains(r, `"wan"`) {
			t.Fatalf("%s: wan named as an allowed ingress", name)
		}
	}
	if strings.Contains(lan, web) || !strings.Contains(wired, web) {
		t.Fatal("443 bridge restriction must exist only in wired-only mode")
	}
}

// nft -j list ruleset shape for the management tables.
func dump(webWired bool) string {
	iif := map[string]any{"meta": map[string]any{"key": "iifname"}}
	m := func(left any, op string, right any) map[string]any {
		return map[string]any{"match": map[string]any{"op": op, "left": left, "right": right}}
	}
	ether := m(map[string]any{"payload": map[string]any{"protocol": "ether", "field": "type"}}, "==", map[string]any{"set": []any{"ip", "ip6"}})
	dport := func(v any) map[string]any {
		return m(map[string]any{"payload": map[string]any{"protocol": "tcp", "field": "dport"}}, "==", v)
	}
	drop := map[string]any{"drop": nil}
	items := []any{
		map[string]any{"metainfo": map[string]any{"version": "1.1.5"}},
		map[string]any{"table": map[string]any{"family": "bridge", "name": "xr1710g_management", "handle": 7}},
		map[string]any{"chain": map[string]any{"family": "bridge", "table": "xr1710g_management", "name": "wired_input", "handle": 1,
			"type": "filter", "hook": "input", "prio": -201, "policy": "accept"}},
	}
	rule := func(family, chain string, expr ...any) map[string]any {
		return map[string]any{"rule": map[string]any{"family": family, "table": "xr1710g_management", "chain": chain, "handle": 3, "expr": expr}}
	}
	if webWired {
		items = append(items, rule("bridge", "wired_input", m(iif, "!=", map[string]any{"set": []any{"lan3", "lan2"}}), ether, dport(443), drop))
	}
	items = append(items, rule("bridge", "wired_input", m(iif, "!=", "lan2"), ether, dport(22), drop),
		map[string]any{"table": map[string]any{"family": "inet", "name": "xr1710g_management", "handle": 8}},
		map[string]any{"chain": map[string]any{"family": "inet", "table": "xr1710g_management", "name": "local_input", "handle": 1,
			"type": "filter", "hook": "input", "prio": -1, "policy": "accept"}},
		rule("inet", "local_input", m(iif, "!=", map[string]any{"set": []any{"lo", "br-lan"}}), dport(map[string]any{"set": []any{22, 443}}), drop))
	raw, _ := json.Marshal(map[string]any{"nftables": items})
	return string(raw)
}

func TestLiveRulesVerifiedPerMode(t *testing.T) {
	lan := sshSettings{true, 22, "lan2", false, false}
	wired := sshSettings{true, 22, "lan2", false, true}
	if !liveManagementRules(dump(false), lan) || !liveManagementRules(dump(true), wired) {
		t.Fatal("matching kernel rules rejected")
	}
	if liveManagementRules(dump(true), lan) || liveManagementRules(dump(false), wired) {
		t.Fatal("kernel rules of the other mode accepted")
	}
}

func TestOOBEPorts(t *testing.T) {
	br := t.TempDir()
	port := func(name, n string) {
		os.MkdirAll(filepath.Join(br, "brif", name), 0755)
		os.WriteFile(filepath.Join(br, "brif", name, "port_no"), []byte(n+"\n"), 0644)
	}
	port("lan1", "0x1")
	port("lan2", "0x2")
	port("lan3", "0x3")
	port("phy0.0-ap0", "0x4") // 2.4 GHz AP
	port("phy0.1-ap0", "0x5") // 5 GHz AP
	all := oobePorts(br, false)
	if len(all) != 5 || !all[4] || !all[5] {
		t.Fatalf("lan mode must admit every br-lan member incl. Wi-Fi: %v", all)
	}
	w := oobePorts(br, true)
	if len(w) != 2 || !w[2] || !w[3] || w[4] {
		t.Fatalf("wired mode must admit lan2/lan3 only: %v", w)
	}
	port("wan", "0x6")
	if oobePorts(br, false) != nil {
		t.Fatal("a bridged wan must deny first-time setup")
	}
	if oobePeer("192.168.1.10", nil) {
		t.Fatal("no ports must deny")
	}
}
