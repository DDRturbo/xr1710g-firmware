package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

func extAPI(group, op string, raw []byte) (object, error) {
	switch group {
	case "credentials":
		return credentials(op, raw)
	case "network":
		if strings.TrimSpace(string(raw)) != "{}" {
			var empty map[string]any
			if strictJSON(raw, &empty) != nil || empty == nil || len(empty) != 0 {
				return nil, refusal("invalid_argument")
			}
		}
		switch op {
		case "wan_detect":
			return wanDetect()
		case "wps_start", "wps_status", "wps_stop":
			return wpsAPI(op)
		}
	case "diag":
		switch op {
		case "ping", "traceroute":
			return routingDiag(op, raw)
		case "iperf_start", "iperf_stop", "iperf_status", "speedtest_start", "speedtest_status", "speedtest_cancel":
			return jobAPI(op, raw)
		}
	}
	return nil, refusal("invalid_argument")
}
func extensionWorker() bool {
	if len(os.Args) == 2 && os.Args[1] == "wps-capable" {
		if !nativeWPS() {
			os.Exit(1)
		}
		return true
	}
	if len(os.Args) != 4 || os.Args[1] != "ext-worker" {
		return false
	}
	kind, id := os.Args[2], os.Args[3]
	if len(id) != 32 || strings.Trim(id, "0123456789abcdef") != "" {
		return true
	}
	switch kind {
	case "wps":
		wpsDeadline(id)
	case "iperf", "speedtest":
		diagWorker(kind, id)
	}
	return true
}

// extensionDescriptorDir holds /etc/xr1710g/extension.d/<id>.json (EXTENSION-CONTRACT
// §2.2): root-owned, not writable by group or others. A variable only for offline tests.
var extensionDescriptorDir = "/etc/xr1710g/extension.d"
var extensionID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

type extensionDescriptor struct {
	ID            string `json:"id"`
	ReservedPorts []int  `json:"reserved_ports"`
}

// extensionDescriptors returns the valid descriptors of installed extensions; an
// unsafe, malformed or mismatched file is ignored (it reserves nothing).
func extensionDescriptors() []extensionDescriptor {
	out := []extensionDescriptor{}
	paths, _ := filepath.Glob(extensionDescriptorDir + "/*.json")
	for _, p := range paths {
		id := strings.TrimSuffix(filepath.Base(p), ".json")
		if !extensionID.MatchString(id) {
			continue
		}
		b, e := fileBytes(p, 65536, false)
		var d extensionDescriptor
		if e != nil || json.Unmarshal(b, &d) != nil || d.ID != id || len(d.ReservedPorts) > 64 {
			continue
		}
		ok := true
		for _, port := range d.ReservedPorts {
			ok = ok && port >= 1 && port <= 65535
		}
		if ok {
			out = append(out, d)
		}
	}
	return out
}
