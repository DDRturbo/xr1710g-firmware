package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// Three consecutive successes before returning to wire, two misses before abandoning it.
// If both controller probes fail, retain the last selected path during a management outage.
type Links struct{ wireUp, wireDown, radioUp int }

func count(v int, ok bool) int {
	if !ok {
		return 0
	}
	if v < 10 {
		return v + 1
	}
	return v
}
func (l *Links) choose(policy, active string, wire, radio bool) string {
	l.wireUp = count(l.wireUp, wire)
	l.wireDown = count(l.wireDown, !wire)
	l.radioUp = count(l.radioUp, radio)
	switch policy {
	case "wired":
		return "wire"
	case "wireless":
		return "radio"
	case "prefer_wired":
		if active == "radio" {
			if l.wireUp >= 3 {
				return "wire"
			}
			return active
		}
		if active == "wire" {
			if l.wireDown >= 2 && l.radioUp >= 2 {
				return "radio"
			}
			return active
		}
		if wire {
			return "wire"
		}
		if radio {
			return "radio"
		}
	}
	return active
}
func master(name string) string {
	p, e := os.Readlink("/sys/class/net/" + name + "/master")
	if e != nil {
		return ""
	}
	return filepath.Base(p)
}

func selected() string {
	switch master("xr-up") {
	case "br-xrw":
		return "wire"
	case "br-xrr":
		return "radio"
	default:
		return ""
	}
}
func runIP(args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "ip", args...).Run()
}
func isolate() error {
	if selected() != "" {
		return runIP("link", "set", "dev", "xr-up", "nomaster")
	}
	return nil
}
func fabricLayout() error {
	if master("lan2") != "br-lan" || master("lan3") != "br-xrw" || master("xr-data") != "br-xr" ||
		master("xr-probe-w") != "br-xrw" || master("xr-probe-r") != "br-xrr" {
		return reject("bridge_layout")
	}
	allowed := map[string]map[string]bool{
		"br-lan": {"lan2": true},
		"br-xr":  {"xr-data": true, "xrap0": true, "xrap5": true, "xrap6": true},
		"br-xrw": {"lan3": true, "xr-probe-w": true, "xr-up": true},
		"br-xrr": {"xrbh0": true, "xr-probe-r": true, "xr-up": true},
	}
	for br, ports := range allowed {
		entries, e := os.ReadDir("/sys/class/net/" + br + "/brif")
		if e != nil {
			return e
		}
		for _, p := range entries {
			if !ports[p.Name()] {
				return reject("unexpected_bridge_port")
			}
		}
	}
	return nil
}
func selectLink(want string) error {
	target := map[string]string{"wire": "br-xrw", "radio": "br-xrr"}[want]
	if target == "" {
		return reject("invalid_path")
	}
	if e := fabricLayout(); e != nil {
		_ = isolate()
		return e
	}
	old := master("xr-up")
	if old == target {
		return nil
	}
	if old != "" && selected() == "" {
		return reject("foreign_uplink")
	}
	if e := isolate(); e != nil {
		return e
	}
	if master("xr-up") != "" {
		return reject("detach_failed")
	}
	if e := runIP("link", "set", "dev", "xr-up", "master", target); e != nil {
		return e
	}
	if master("xr-up") != target {
		return reject("attach_failed")
	}
	return nil
}
