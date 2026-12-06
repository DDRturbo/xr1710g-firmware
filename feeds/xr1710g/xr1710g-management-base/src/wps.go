package main

import (
	"context"
	"encoding/json"
	"os"
	"sort"
	"strings"
	"time"
)

type wpsWindow struct {
	ID      string
	Until   int64
	Objects []string
	State   string
}

const wpsFile = extDir + "/wps.json"

func wpsRead() (wpsWindow, error) {
	var w wpsWindow
	e := readState(wpsFile, &w)
	if os.IsNotExist(e) {
		return w, nil
	}
	return w, e
}
func hostCall(name, method string) (object, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	out, e := boundedCommand(ctx, "/bin/ubus", "-t", "1", "call", name, method, "{}")
	if e != nil {
		return nil, e
	}
	var r object
	if strings.TrimSpace(out) == "" {
		return object{}, nil
	}
	if e = json.Unmarshal([]byte(out), &r); e != nil {
		return nil, e
	}
	return r, nil
}
func wpsObjects() (map[string]string, bool, bool, error) {
	var t struct {
		Managed  bool
		Eligible map[string]string
	}
	raw, e := run("/usr/share/xr1710g/t6-api-2/wps-topology.uc")
	if e != nil || json.Unmarshal([]byte(raw), &t) != nil {
		return nil, false, false, refusal("wireless_unavailable")
	}
	capable := false
	targets := map[string]string{}
	list, _ := run("/bin/ubus", "-v", "list", "hostapd.*")
	methods := map[string]map[string]bool{}
	var name string
	for _, line := range strings.Split(list, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "'") {
			name, _, _ = strings.Cut(line[1:], "'")
			methods[name] = map[string]bool{}
		} else if name != "" && strings.HasPrefix(line, "\"") {
			method, _, _ := strings.Cut(line[1:], "\"")
			methods[name][method] = true
		}
	}
	for n, api := range methods {
		if !strings.HasPrefix(n, "hostapd.") || !api["wps_status"] || !api["wps_start"] || !api["wps_cancel"] {
			continue
		}
		capable = true
		band := t.Eligible[n]
		if band == "" {
			continue
		}
		current, e := hostCall(n, "get_status")
		if e != nil {
			continue
		}
		freq, _ := current["freq"].(float64)
		if current["status"] != "ENABLED" {
			continue
		}
		if (band == "2g" && freq >= 2400 && freq <= 2500) || (band == "5g" && freq >= 4900 && freq < 5925) {
			targets[n] = band
		}
	}
	return targets, t.Managed, capable || nativeWPS(), nil
}
func nativeWPS() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, _ := boundedCommand(ctx, "/usr/sbin/hostapd", "/usr/share/xr1710g/t6-api-2/wps-probe.conf")
	return strings.Contains(out, "unknown configuration item 'xr1710g_probe_end'") && !strings.Contains(out, "unknown configuration item 'wps_state'")
}
func wpsCancel(w *wpsWindow, state string) error {
	// Cancel every enrolled BSS even when another one disappeared or failed.
	var failed bool
	for _, n := range w.Objects {
		if _, e := hostCall(n, "wps_cancel"); e != nil {
			status, err := hostCall(n, "wps_status")
			if err == nil && status["pbc_status"] != "Active" {
				continue
			}
			objects, listErr := run("/bin/ubus", "list")
			present := false
			for _, object := range strings.Fields(objects) {
				if object == n {
					present = true
				}
			}
			if listErr != nil || present {
				failed = true
			}
		}
	}
	if failed {
		return refusal("wps_cancel_failed")
	}
	w.Objects = nil
	w.ID = ""
	w.State = state
	w.Until = monoMillis()
	return saveState(wpsFile, w)
}
func wpsAPI(op string) (object, error) {
	lock, e := extLock("wps")
	if e != nil {
		return nil, e
	}
	defer lock.Close()
	if op == "wps_start" {
		mesh, e := lockedDir("/etc/xrmesh-switch")
		if e != nil {
			return nil, e
		}
		defer mesh.Close()
		config, e := lockedDir("/etc/config")
		if e != nil {
			return nil, e
		}
		defer config.Close()
	}
	w, e := wpsRead()
	if e != nil {
		return nil, e
	}
	if op == "wps_stop" {
		if e = wpsCancel(&w, "idle"); e != nil {
			return nil, e
		}
		return object{"active": false, "state": "idle"}, nil
	}
	targets, managed, supported, e := wpsObjects()
	if e != nil {
		return nil, e
	}
	bands := []string{"2g", "5g"}
	now := monoMillis()
	if w.ID != "" && now >= w.Until {
		if e = wpsCancel(&w, "timeout"); e != nil {
			return nil, e
		}
	}
	if op == "wps_status" {
		if !supported {
			return object{"supported": false, "eligible_count": 0, "reason": "wpad_wps_unavailable", "active": false, "state": "unsupported", "remaining_seconds": 0, "bands": bands}, nil
		}
		if w.ID != "" {
			for _, n := range w.Objects {
				s, e := hostCall(n, "wps_status")
				if e == nil && s["pbc_status"] != "Active" && s["last_wps_result"] == "Success" {
					if e = wpsCancel(&w, "success"); e != nil {
						return nil, e
					}
					break
				}
			}
		}
		state := w.State
		if state == "" || (state == "timeout" && now-w.Until >= 2000) {
			state = "idle"
		}
		remaining := int64(0)
		if w.ID != "" {
			remaining = max(0, (w.Until-monoMillis()+999)/1000)
		}
		// WPS needs a running 2.4/5 GHz AP with WPA2 or WPA2/WPA3 (6 GHz SAE-only is out of scope).
		var reason any
		if len(targets) == 0 {
			reason = "no_secured_ap"
		}
		return object{"supported": true, "eligible_count": len(targets), "reason": reason, "active": w.ID != "", "state": state, "remaining_seconds": remaining, "bands": bands}, nil
	}
	if !supported {
		return nil, refusal("wps_unsupported")
	}
	if managed {
		return nil, refusal("mesh_managed_wireless")
	}
	if w.ID != "" {
		return nil, refusal("wps_active")
	}
	if len(targets) == 0 {
		return nil, refusal("wps_no_eligible_ap")
	}
	list := []string{}
	for n := range targets {
		list = append(list, n)
	}
	sort.Strings(list)
	for _, n := range list {
		s, e := hostCall(n, "wps_status")
		if e != nil || s["pbc_status"] == "Active" {
			return nil, refusal("wps_active")
		}
	}
	id, e := extID()
	if e != nil {
		return nil, e
	}
	w = wpsWindow{ID: id, Until: monoMillis() + 120000, Objects: list, State: "active"}
	if e = saveState(wpsFile, &w); e != nil {
		return nil, e
	}
	if e = spawnWorker("wps", id); e != nil {
		wpsCancel(&w, "idle")
		return nil, e
	}
	for _, n := range list {
		if _, e = hostCall(n, "wps_start"); e != nil {
			if ce := wpsCancel(&w, "idle"); ce != nil {
				return nil, ce
			}
			return nil, refusal("wps_start_failed")
		}
	}
	return object{"active": true, "remaining_seconds": 120, "bands": bands}, nil
}
func wpsDeadline(id string) {
	for {
		w, e := wpsRead()
		if e != nil || w.ID != id {
			return
		}
		left := w.Until - monoMillis()
		if left > 0 {
			time.Sleep(time.Duration(min(left, 1000)) * time.Millisecond)
			continue
		}
		l, e := extLock("wps")
		if e == nil {
			w, e = wpsRead()
			done := e != nil || w.ID != id
			if !done {
				done = wpsCancel(&w, "timeout") == nil
			}
			l.Close()
			if done {
				return
			}
		}
		time.Sleep(40 * time.Millisecond)
	}
}
