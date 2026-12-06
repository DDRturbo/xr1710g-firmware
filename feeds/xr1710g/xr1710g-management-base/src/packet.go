package main

import (
	"encoding/json"
	"fmt"
	"strings"
)

type chainID struct{ Family, Table, Name string }
type nftChain struct{ Family, Table, Name, Hook, Policy string }
type nftRule struct {
	Family, Table, Chain string
	Expr                 []map[string]any
}
type pathRules struct {
	chains map[chainID]nftChain
	rules  map[chainID][]nftRule
}
type packet struct {
	in, out, protocol, transport, state string
	sport, dport                        int
}
type verdict int

const (
	next     verdict = 0
	accepted verdict = 1
	denied   verdict = 2
	returned verdict = 4
)

func member(key, value any) (bool, bool) {
	if set, ok := value.(map[string]any); ok {
		if items, ok := set["set"].([]any); ok {
			for _, v := range items {
				same, known := member(key, v)
				if !known {
					return false, false
				}
				if same {
					return true, true
				}
			}
			return false, true
		}
		if r, ok := set["range"].([]any); ok && len(r) == 2 {
			n, ok := key.(int)
			a, oka := r[0].(float64)
			b, okb := r[1].(float64)
			return ok && oka && okb && n >= int(a) && n <= int(b), ok && oka && okb
		}
		return false, false
	}
	if arr, ok := value.([]any); ok {
		for _, v := range arr {
			b, k := member(key, v)
			if !k {
				return false, false
			}
			if b {
				return true, true
			}
		}
		return false, true
	}
	switch v := value.(type) {
	case string:
		return fmt.Sprint(key) == v, true
	case float64:
		n, ok := key.(int)
		return ok && n == int(v), ok
	}
	return false, false
}
func property(expr any, p packet) (any, bool) {
	x, ok := expr.(map[string]any)
	if !ok {
		return nil, false
	}
	if v, ok := x["meta"].(map[string]any); ok {
		switch v["key"] {
		case "iifname":
			return p.in, true
		case "oifname":
			return p.out, true
		case "nfproto":
			return p.protocol, true
		case "l4proto":
			return p.transport, true
		}
	}
	if v, ok := x["payload"].(map[string]any); ok {
		switch v["protocol"] {
		case "tcp":
			switch v["field"] {
			case "sport":
				return p.sport, p.sport != 0
			case "dport":
				return p.dport, p.dport != 0
			}
		case "ether":
			if v["field"] == "type" {
				return "ip", true
			}
		case "ip":
			if v["field"] == "protocol" {
				return "tcp", true
			}
		}
	}
	if v, ok := x["ct"].(map[string]any); ok && v["key"] == "state" {
		return p.state, true
	}
	return nil, false
}
func (r pathRules) rule(id chainID, rule nftRule, p packet, depth int) (verdict, bool) {
	unknown := false
	for _, expr := range rule.Expr {
		for kind, arg := range expr {
			switch kind {
			case "counter", "log", "comment":
				continue
			case "match":
				m, ok := arg.(map[string]any)
				if !ok {
					return denied, false
				}
				val, k := property(m["left"], p)
				op := m["op"]
				if !k || (op != "==" && op != "!=" && op != "in") {
					unknown = true
					continue
				}
				b, k := member(val, m["right"])
				if !k {
					unknown = true
					continue
				}
				if (op == "!=" && b) || (op != "!=" && !b) {
					return next, false
				}
			case "vmap":
				v, ok := arg.(map[string]any)
				if !ok {
					return denied, false
				}
				val, k := property(v["key"], p)
				m, _ := v["data"].(map[string]any)
				entries, ok := m["set"].([]any)
				if !k || !ok {
					return denied, false
				}
				for _, entry := range entries {
					pair, ok := entry.([]any)
					if !ok || len(pair) != 2 {
						return denied, false
					}
					if pair[0] == val {
						a, _ := pair[1].(map[string]any)
						if _, ok = a["accept"]; ok {
							return accepted, unknown
						}
						return denied, unknown
					}
				}
				return next, false
			case "accept":
				return accepted, unknown
			case "drop", "reject", "queue", "dnat", "snat", "redirect", "tproxy", "masquerade", "notrack":
				return denied, unknown
			case "return":
				return returned, unknown
			case "jump", "goto":
				v, _ := arg.(map[string]any)
				target, _ := v["target"].(string)
				sub := r.walk(chainID{id.Family, id.Table, target}, p, depth+1)
				if kind == "jump" && sub&returned != 0 {
					// A returned path continues in the caller.
					return sub &^ returned, true
				}
				return sub, unknown
			case "limit":
				unknown = true
			default:
				return denied, unknown
			}
		}
	}
	return next, false
}
func (r pathRules) walk(id chainID, p packet, depth int) verdict {
	c, ok := r.chains[id]
	if !ok || depth > 16 {
		return denied
	}
	// The standard SYN flood chain returns new connections below its limit.
	if id.Family == "inet" && id.Table == "fw4" && id.Name == "syn_flood" {
		rules := r.rules[id]
		if len(rules) == 2 {
			a, b := rules[0].Expr, rules[1].Expr
			if len(a) >= 2 && len(b) >= 1 {
				lim, _ := a[0]["limit"].(map[string]any)
				rate, _ := lim["rate"].(float64)
				_, ret := a[len(a)-1]["return"]
				_, drop := b[len(b)-1]["drop"]
				ordinary := true
				for _, expr := range append(append([]map[string]any{}, a[1:len(a)-1]...), b[:len(b)-1]...) {
					if _, ok := expr["counter"]; !ok || len(expr) != 1 {
						ordinary = false
					}
				}
				if rate > 0 && lim["inv"] != true && ordinary && ret && drop {
					return returned
				}
			}
		}
	}
	var results verdict
	for _, rule := range r.rules[id] {
		v, maybe := r.rule(id, rule, p, depth)
		if c.Hook != "" && v&returned != 0 {
			v &^= returned
			if c.Policy == "accept" {
				v |= accepted
			} else {
				v |= denied
			}
		}
		results |= v
		if v != next && !maybe {
			return results
		}
		if results&denied != 0 {
			return results
		}
	}
	if c.Hook == "" {
		return results | returned
	}
	if c.Policy == "accept" {
		return results | accepted
	}
	return results | denied
}
func checkHooks(raw string) bool {
	cfg, e := sshOptions()
	if e != nil {
		return false
	}
	var dump struct {
		Nftables []struct {
			Chain *nftChain
			Rule  *nftRule
		}
	}
	if json.Unmarshal([]byte(raw), &dump) != nil || len(dump.Nftables) == 0 {
		return false
	}
	r := pathRules{map[chainID]nftChain{}, map[chainID][]nftRule{}}
	for _, e := range dump.Nftables {
		if c := e.Chain; c != nil {
			r.chains[chainID{c.Family, c.Table, c.Name}] = *c
		}
		if v := e.Rule; v != nil {
			id := chainID{v.Family, v.Table, v.Chain}
			r.rules[id] = append(r.rules[id], *v)
		}
	}
	for id, c := range r.chains {
		if c.Hook != "" && id.Family == "arp" && (c.Policy != "accept" || len(r.rules[id]) > 0) {
			return false
		}
		if c.Hook == "" || id.Family == "ip6" || id.Family == "arp" {
			continue
		}
		ingress := false
		switch c.Hook {
		case "input", "prerouting", "ingress":
			ingress = true
		case "output", "postrouting", "egress":
		case "forward":
			continue
		default:
			return false
		}
		in, out := "", "br-lan"
		state := "established"
		sport, dport := cfg.Port, 0
		if ingress {
			in, out = "br-lan", ""
			state = "new"
			sport, dport = 0, cfg.Port
		}
		if id.Family == "bridge" || id.Family == "netdev" {
			if ingress {
				in = "lan2"
			} else {
				out = "lan2"
			}
		}
		// Mainline's global MSS adjustments are confined to forward, already skipped.
		if r.walk(id, packet{in, out, "ipv4", "tcp", state, sport, dport}, 0)&denied != 0 {
			return false
		}
	}
	for _, id := range []chainID{{"inet", "fw4", "input"}, {"bridge", "xr1710g_management", "wired_input"}, {"inet", "xr1710g_management", "local_input"}} {
		if r.chains[id].Hook != "input" {
			return false
		}
	}
	return true
}
func firewallReady() bool {
	if _, e := run("/usr/libexec/xr1710g-rescue-config"); e != nil {
		return false
	}
	if _, e := run("/etc/init.d/firewall", "enabled"); e != nil {
		return false
	}
	if configValue("firewall.xr1710g_management.path") != "/etc/xr1710g/management.nft" || configValue("firewall.xr1710g_management.enabled") != "1" {
		return false
	}
	if configValue("firewall.xr1710g_rescue.src") != "lan" || configValue("firewall.xr1710g_rescue.target") != "ACCEPT" || configValue("firewall.xr1710g_rescue.dest_port") != configValue("dropbear.main.Port") {
		return false
	}
	changes, e := run("/sbin/uci", "changes", "firewall")
	if e != nil || strings.TrimSpace(changes) != "" {
		return false
	}
	raw, e := run("/usr/sbin/nft", "-s", "-j", "list", "ruleset")
	return e == nil && checkHooks(raw)
}
