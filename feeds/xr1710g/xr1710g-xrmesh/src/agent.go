package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type RPC func(string, map[string]any) (Status, error)
type Iface struct {
	Band     string
	Purpose  string
	Stations []struct {
		MAC        string
		Authorized *bool
		Signal     *int `json:"signal_dbm"`
	}
}
type Status struct {
	OK                         bool
	Error, Change, Role, Token string
	ID                         string `json:"change_id"`
	Pending                    string `json:"pending_id"`
	Last                       string `json:"last_confirmed_id"`
	Ready                      bool   `json:"service_ready"`
	Interfaces                 map[string]Iface
}
type Journal struct {
	Boot              string
	Deadline          int64
	Version           uint64
	Policy, Lease     string
	Target            uint64
	PendingPolicy, ID string
	Failed            bool
}
type Agent struct {
	dir, run string
	gateway  bool
	rpc      RPC
	j        Journal
}

func openAgent(dir, run string, gw bool, rpc RPC) (*Agent, error) {
	a := &Agent{dir: dir, run: run, gateway: gw, rpc: rpc}
	e := load(filepath.Join(dir, "version.json"), &a.j)
	if os.IsNotExist(e) {
		e = nil
	}
	return a, e
}
func (a *Agent) write(j Journal) error {
	if e := save(filepath.Join(a.dir, "version.json"), j); e != nil {
		return e
	}
	a.j = j
	return nil
}
func (a *Agent) done() error {
	j := a.j
	j.Version = j.Target
	j.Policy = j.PendingPolicy
	j.Target = 0
	j.ID = ""
	j.PendingPolicy = ""
	j.Failed = false
	if e := a.write(j); e != nil {
		return e
	}
	os.Remove(filepath.Join(a.run, "claim"))
	return nil
}
func (a *Agent) failure() error {
	j := a.j
	j.Failed = true
	j.Target = 0
	j.ID = ""
	j.PendingPolicy = ""
	return a.write(j)
}
func (a *Agent) report(active string) (Report, error) {
	st, e := a.rpc("status", map[string]any{})
	if e != nil {
		return Report{}, e
	}
	if a.j.Target != 0 {
		switch {
		case st.Last == a.j.ID && st.Change == "idle":
			e = a.done()
		case !a.trialCurrent():
			e = a.failure()
		case a.j.ID == "unchanged" && st.Change == "idle":
		case st.Pending != a.j.ID || st.Change == "expired" || st.Change == "recovery_required":
			e = a.failure()
		}
		if e != nil {
			return Report{}, e
		}
	}
	r := Report{Version: a.j.Version, Trial: a.j.Target, Lease: a.j.Lease, Failed: a.j.Failed, Ready: st.Ready, Active: active}
	if a.j.Target != 0 && a.j.ID != "unchanged" && st.Change != "awaiting_confirmation" {
		r.Ready = false
	}
	for _, i := range st.Interfaces {
		for _, s := range i.Stations {
			if i.Purpose == "backhaul" {
				if s.Signal != nil {
					r.Signal = s.Signal
				}
				continue
			}
			if len(r.Stations) < 256 && s.Authorized != nil && *s.Authorized && macRE.MatchString(strings.ToLower(s.MAC)) {
				r.Stations = append(r.Stations, Station{MAC: strings.ToLower(s.MAC), RSSI: s.Signal, Band: i.Band})
			}
		}
	}
	return r, nil
}
func (a *Agent) effectivePolicy() string {
	if a.j.Target != 0 && a.trialCurrent() {
		return a.j.PendingPolicy
	}
	if a.j.Policy == "" {
		return "wired"
	}
	return a.j.Policy
}
func bootID() string {
	b, _ := os.ReadFile("/proc/sys/kernel/random/boot_id")
	return strings.TrimSpace(string(b))
}
func (a *Agent) trialCurrent() bool {
	return a.j.Boot != "" && a.j.Boot == bootID() && time.Now().Unix() < a.j.Deadline
}
func (a *Agent) process(o Offer) error {
	if o.Action == "hold" {
		return nil
	}
	if len(o.Lease) != 32 || o.Version == 0 {
		return reject("invalid_offer")
	}
	j := a.j
	if o.Action == "confirm" {
		if o.Lease != j.Lease || o.Version != j.Target || !a.trialCurrent() {
			return reject("wrong_trial")
		}
		if j.ID == "unchanged" {
			return a.done()
		}
		var claim map[string]any
		if e := load(filepath.Join(a.run, "claim"), &claim); e != nil {
			return e
		}
		st, e := a.rpc("confirm", claim)
		if e != nil {
			return e
		}
		if !st.OK || st.ID != j.ID {
			return reject("confirm_unavailable")
		}
		return a.done()
	}
	if o.Action != "apply" || o.Profile == nil || !o.Profile.valid() || o.Version < j.Version {
		return reject("invalid_offer")
	}
	if o.Lease == j.Lease && (j.Failed || j.Target != 0 || j.Version == o.Version) {
		return nil
	}
	if j.Target != 0 {
		return reject("busy")
	}
	p := o.Profile
	role := "node_fabric_wds"
	if a.gateway {
		role = "gateway_wds"
	}
	if p.Policy == "wired" {
		role = "node_fabric_wired"
		if a.gateway {
			role = "gateway_wired"
		}
	}
	owner := randomID()
	q := map[string]any{"owner": owner, "role": role, "ssid": p.SSID, "key": p.Key, "client_bands": p.Bands, "backhaul": p.Backhaul, "backhaul_key": p.BackhaulKey}
	st, e := a.rpc("preview", q)
	if e != nil {
		return e
	}
	j.Lease = o.Lease
	j.Target = o.Version
	j.Boot = bootID()
	j.Deadline = time.Now().Unix() + 45
	j.PendingPolicy = p.Policy
	j.Failed = false
	j.ID = st.ID
	if !st.OK {
		if st.Error == "busy" || st.Error == "stale" {
			return reject("busy")
		}
		if st.Error == "unchanged" {
			current, e := a.rpc("status", map[string]any{})
			if e != nil || !current.Ready || current.Change != "idle" || current.Role != role {
				return reject("not_ready")
			}
			// With no radio change, still wait for an authenticated usable policy path on next poll.
			j.ID = "unchanged"
			if e = a.write(j); e != nil {
				return e
			}
			return nil
		}
		j.Failed = true
		j.Target = 0
		j.ID = ""
		return a.write(j)
	}
	claim := map[string]any{"owner": owner, "token": st.Token}
	if e = save(filepath.Join(a.run, "claim"), claim); e != nil {
		return e
	}
	if e = a.write(j); e != nil {
		return e
	}
	st, e = a.rpc("apply", claim)
	if e != nil {
		return e
	} // Reconcile a lost response via the FIX-01 change ID.
	if !st.OK {
		a.rpc("cancel", claim)
		return a.failure()
	}
	return nil
}

// No secret arguments in argv. This adapter has exactly one local ubus object.
func wirelessRPC(method string, req map[string]any) (Status, error) {
	data, _ := json.Marshal(req)
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/ucode", "/usr/share/xrmesh/call.uc", method)
	cmd.Stdin = bytes.NewReader(data)
	out, e := cmd.Output()
	var s Status
	if e != nil || len(out) > 131072 || json.Unmarshal(out, &s) != nil {
		return s, reject("wireless_unavailable")
	}
	return s, nil
}
