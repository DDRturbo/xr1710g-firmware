package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The base keeps only the ports it actually uses; an extension reserves its own
// ports through its root-owned descriptor (EXTENSION-CONTRACT §2.2).
func TestValidPortUsesBaseAndExtensionReservedPorts(t *testing.T) {
	dir := t.TempDir()
	savedDir, savedOwner := extensionDescriptorDir, ownerUID
	extensionDescriptorDir, ownerUID = dir, uint32(os.Getuid())
	defer func() { extensionDescriptorDir, ownerUID = savedDir, savedOwner }()

	for _, p := range []int{53, 443, 9443} {
		if validPort(p) {
			t.Fatalf("base port %d must stay reserved", p)
		}
	}
	for _, p := range []int{22, 2222, 8443, 8888, 9090} {
		if !validPort(p) {
			t.Fatalf("port %d is not used by the base and must be allowed without extensions", p)
		}
	}
	write := func(name, body string, mode os.FileMode) {
		p := filepath.Join(dir, name)
		os.Remove(p)
		if err := os.WriteFile(p, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
		os.Chmod(p, mode)
	}
	write("demo.json", `{"id":"demo","version":"1","reserved_ports":[8443,8888]}`, 0644)
	if validPort(8443) || validPort(8888) || !validPort(9090) {
		t.Fatal("ports declared by an installed extension must be reserved, others not")
	}
	// The stored configuration is read with base rules only, so an extension
	// reserving the current SSH port never locks the SSH settings page.
	if !basePort(8443) || !basePort(8888) || basePort(443) || basePort(80) {
		t.Fatal("basePort must ignore extension reservations and keep base rules")
	}
	// Unsafe or mismatched descriptors reserve nothing.
	write("demo.json", `{"id":"other","reserved_ports":[8443]}`, 0644)
	if !validPort(8443) {
		t.Fatal("descriptor id must match its file name")
	}
	write("demo.json", `{"id":"demo","reserved_ports":[8443]}`, 0666)
	if !validPort(8443) {
		t.Fatal("a world-writable descriptor must be ignored")
	}
	write("demo.json", `{"id":"demo","reserved_ports":[70000]}`, 0644)
	if !validPort(2222) || len(extensionDescriptors()) != 0 {
		t.Fatal("an out-of-range port invalidates the descriptor")
	}
}

// WAN never reaches 22 or 443, also after SSH moved to another port.
func TestManagementRulesAlwaysBlock22OnWAN(t *testing.T) {
	r := sshRules(sshSettings{true, 2222, "lan2", false, false})
	if !strings.Contains(r, `iifname != { "lo", "br-lan" } tcp dport { 22, 2222, 443 } drop`) {
		t.Fatalf("moved SSH port must keep 22 in the WAN drop set:\n%s", r)
	}
	if !strings.Contains(sshRules(sshSettings{true, 22, "lan2", false, false}), "tcp dport { 22, 443 } drop") {
		t.Fatal("default rendering must stay { 22, 443 }")
	}
	if wanPorts(2222, 3333) != "{ 22, 2222, 3333, 443 }" || wanPorts(22) != "{ 22, 443 }" || wanPorts(443) != "{ 22, 443 }" {
		t.Fatalf("unexpected WAN set: %s %s", wanPorts(2222, 3333), wanPorts(22))
	}
	legacy := legacyRules(sshSettings{true, 2222, "lan2", false, false})
	if !strings.Contains(legacy, "tcp dport { 2222, 443 } drop") {
		t.Fatalf("legacy rendering must be recognised: %s", legacy)
	}
}

// The kernel lists anonymous set members in its own order: compare as a set.
func TestLiveRulesAcceptThreeMemberWANSetInAnyOrder(t *testing.T) {
	cfg := sshSettings{true, 2222, "lan2", false, false}
	iif := map[string]any{"meta": map[string]any{"key": "iifname"}}
	m := func(l any, op string, r any) map[string]any {
		return map[string]any{"match": map[string]any{"left": l, "op": op, "right": r}}
	}
	dport := func(v any) map[string]any {
		return m(map[string]any{"payload": map[string]any{"protocol": "tcp", "field": "dport"}}, "==", v)
	}
	ether := m(map[string]any{"payload": map[string]any{"protocol": "ether", "field": "type"}}, "==", map[string]any{"set": []any{"ip6", "ip"}})
	drop := map[string]any{"drop": nil}
	rule := func(fam, chain string, expr ...any) map[string]any {
		return map[string]any{"rule": map[string]any{"family": fam, "table": "xr1710g_management", "chain": chain, "handle": 3, "expr": expr}}
	}
	dump := func(set []any) string {
		items := []any{
			map[string]any{"table": map[string]any{"family": "bridge", "name": "xr1710g_management", "handle": 1}},
			map[string]any{"chain": map[string]any{"family": "bridge", "table": "xr1710g_management", "name": "wired_input", "type": "filter", "hook": "input", "prio": -201, "policy": "accept", "handle": 1}},
			rule("bridge", "wired_input", m(iif, "!=", "lan2"), ether, dport(2222), drop),
			map[string]any{"table": map[string]any{"family": "inet", "name": "xr1710g_management", "handle": 2}},
			map[string]any{"chain": map[string]any{"family": "inet", "table": "xr1710g_management", "name": "local_input", "type": "filter", "hook": "input", "prio": -1, "policy": "accept", "handle": 1}},
			rule("inet", "local_input", m(iif, "!=", map[string]any{"set": []any{"br-lan", "lo"}}), dport(map[string]any{"set": set}), drop),
		}
		b, _ := json.Marshal(map[string]any{"nftables": items})
		return string(b)
	}
	if !liveManagementRules(dump([]any{22, 443, 2222}), cfg) {
		t.Fatal("{ 22, 443, 2222 } in kernel order must match")
	}
	if liveManagementRules(dump([]any{443, 2222}), cfg) {
		t.Fatal("a WAN set without 22 must not match")
	}
	if liveManagementRules(dump([]any{22, 443, 443}), cfg) {
		t.Fatal("set members are compared exactly")
	}
}
