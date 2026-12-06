package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

type Controller struct {
	mu           sync.Mutex
	path         string
	db           Database
	seen         map[string]Snapshot
	pending      map[string]time.Time
	witnessLease string
	witnessAfter int64
}

func openController(dir string) (*Controller, error) {
	c := &Controller{path: filepath.Join(dir, "fleet.json"), seen: map[string]Snapshot{}, pending: map[string]time.Time{}}
	e := load(c.path, &c.db)
	if os.IsNotExist(e) {
		c.db = Database{Members: map[string]uint64{"gateway": 0}, Revoked: map[string]bool{}}
		e = save(c.path, c.db)
	}
	if e == nil && (c.db.Members == nil || c.db.Revoked == nil) {
		return nil, reject("invalid_database")
	}
	return c, e
}

// Only install new in-memory state after its atomic on-disk replacement succeeds.
func (c *Controller) change(fn func(*Database)) error {
	d := c.db
	d.Members = map[string]uint64{}
	for k, v := range c.db.Members {
		d.Members[k] = v
	}
	d.Revoked = map[string]bool{}
	d.Overrides = make(map[string]NodePolicy, len(c.db.Overrides))
	for k, v := range c.db.Overrides {
		d.Overrides[k] = v
	}
	for k, v := range c.db.Revoked {
		d.Revoked[k] = v
	}
	fn(&d)
	if e := save(c.path, d); e != nil {
		return e
	}
	c.db = d
	return nil
}
func (c *Controller) hello(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.db.Revoked[id] {
		return false
	}
	if _, ok := c.db.Members[id]; ok {
		return true
	}
	now := time.Now()
	for k, t := range c.pending {
		if now.Sub(t) > 2*time.Minute {
			delete(c.pending, k)
		}
	}
	if len(c.pending) < 64 {
		c.pending[id] = now
	}
	return false
}
func (c *Controller) exchange(id string, r Report) (Offer, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	version, ok := c.db.Members[id]
	if !ok || !r.valid() {
		return Offer{}, reject("denied")
	}
	c.seen[id] = Snapshot{ID: id, Online: true, LastSeen: time.Now().Unix(), Report: r}
	hold := Offer{Action: "hold", Version: c.db.Version}
	f := c.db.Flight
	if f != nil && f.ID == id && f.Lease == r.Lease {
		if r.Failed {
			return hold, c.change(func(d *Database) { d.Paused = true; d.Flight = nil })
		}
		if r.Version == f.Version && r.Ready && r.Trial == 0 {
			return hold, c.change(func(d *Database) { d.Members[id] = f.Version; d.Flight = nil })
		}
		if r.Trial == f.Version && r.Ready {
			if id == "gateway" && len(c.db.Members) > 1 && c.db.Members["gateway"] != 0 {
				if c.witnessLease != f.Lease {
					c.witnessLease = f.Lease
					c.witnessAfter = time.Now().Unix()
					return hold, nil
				}
				witnessed := false
				for k, s := range c.seen {
					if k != "gateway" && s.LastSeen > c.witnessAfter && s.Report.Ready {
						witnessed = true
						break
					}
				}
				if !witnessed {
					return hold, nil
				}
			}
			return Offer{Action: "confirm", Version: f.Version, Lease: f.Lease}, nil
		}
	}
	if c.db.Paused || c.db.Version == 0 || f != nil && f.ID != id {
		return hold, nil
	}
	if f == nil {
		if version == c.db.Version && r.Version == version {
			return hold, nil
		}
		if id != "gateway" && c.db.Members["gateway"] != c.db.Version {
			return hold, nil
		}
		f = &Flight{ID: id, Lease: randomID(), Version: c.db.Version}
		if e := c.change(func(d *Database) { d.Flight = f }); e != nil {
			return Offer{}, e
		}
	}
	p := perNode(c.db.Profile, c.db.Overrides, id)
	return Offer{Action: "apply", Version: f.Version, Lease: f.Lease, Profile: &p}, nil
}

type AdminRequest struct {
	Overrides map[string]NodePolicy
	ID        string
	Expected  uint64
	Profile   *Profile
}

func (c *Controller) admin(action string, q AdminRequest) (any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch action {
	case "inventory":
		v := Inventory{Version: c.db.Version, Paused: c.db.Paused}
		if c.db.Flight != nil {
			v.InFlight = c.db.Flight.ID
		}
		for k := range c.db.Members {
			s := c.seen[k]
			s.ID = k
			s.Online = s.LastSeen != 0 && time.Now().Unix()-s.LastSeen < 25
			s.Report.Lease = ""
			s.ConfirmedVersion = c.db.Members[k]
			if k != "gateway" && s.Online && s.Report.Ready {
				s.Parent = "gateway"
			}
			v.Members = append(v.Members, s)
		}
		for k, t := range c.pending {
			if time.Since(t) < 2*time.Minute {
				v.Pending = append(v.Pending, k)
			}
		}
		sort.Strings(v.Pending)
		sort.Slice(v.Members, func(i, j int) bool { return v.Members[i].ID < v.Members[j].ID })
		return v, nil
	case "approve":
		t, ok := c.pending[q.ID]
		if !idRE.MatchString(q.ID) || !ok || time.Since(t) > 2*time.Minute || c.db.Revoked[q.ID] || len(c.db.Members) >= 33 {
			return nil, reject("unavailable_identity")
		}
		if e := c.change(func(d *Database) { d.Members[q.ID] = 0 }); e != nil {
			return nil, e
		}
		delete(c.pending, q.ID)
	case "remove":
		if _, ok := c.db.Members[q.ID]; !idRE.MatchString(q.ID) || !ok {
			return nil, reject("unknown_node")
		}
		if e := c.change(func(d *Database) {
			delete(d.Members, q.ID)
			delete(d.Overrides, q.ID)
			d.Revoked[q.ID] = true
			if d.Flight != nil && d.Flight.ID == q.ID {
				d.Flight = nil
				d.Paused = true
			}
		}); e != nil {
			return nil, e
		}
		delete(c.seen, q.ID)
		delete(c.pending, q.ID)
	case "publish":
		if q.Profile == nil || !q.Profile.valid() || q.Expected != c.db.Version || c.db.Flight != nil {
			return nil, reject("invalid_or_conflict")
		}
		p := *q.Profile
		for id := range q.Overrides {
			if _, ok := c.db.Members[id]; !ok || id == "gateway" || !perNode(p, q.Overrides, id).valid() {
				return nil, reject("invalid_node_policy")
			}
		}
		// A live radio-only leaf cannot receive a new backhaul secret after its gateway switches.
		if c.db.Version > 0 && len(c.db.Members) > 1 && (p.Backhaul != c.db.Profile.Backhaul || p.BackhaulKey != c.db.Profile.BackhaulKey) {
			for id := range c.db.Members {
				if id == "gateway" {
					continue
				}
				s := c.seen[id]
				if time.Now().Unix()-s.LastSeen >= 25 || s.Report.Active != "wire" || !s.Report.Ready {
					return nil, reject("wire_all_nodes_first")
				}
			}
		}
		// Changing a gateway from wireless to wired while leaves depend on radio is unsafe.
		if e := c.change(func(d *Database) { d.Profile = p; d.Overrides = q.Overrides; d.Version++; d.Paused = false }); e != nil {
			return nil, e
		}
	case "retry":
		if !c.db.Paused || q.Expected != c.db.Version {
			return nil, reject("not_paused")
		}
		if e := c.change(func(d *Database) { d.Paused = false }); e != nil {
			return nil, e
		}
	default:
		return nil, reject("unknown_method")
	}
	return map[string]any{"ok": true, "version": c.db.Version}, nil
}
func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
func (c *Controller) peerHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" || r.TLS == nil || len(r.TLS.PeerCertificates) != 1 {
		http.Error(w, "denied", 403)
		return
	}
	id := fingerprint(r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo)
	if r.URL.Path == "/hello" {
		if !c.hello(id) {
			c.mu.Lock()
			revoked := c.db.Revoked[id]
			c.mu.Unlock()
			if revoked {
				http.Error(w, "revoked", 410)
			} else {
				http.Error(w, "not enrolled", 403)
			}
			return
		}
		reply(w, map[string]bool{"ok": true})
		return
	}
	if r.URL.Path != "/poll" {
		http.NotFound(w, r)
		return
	}
	var req Report
	if decode(http.MaxBytesReader(w, r.Body, 32768), &req) != nil {
		http.Error(w, "invalid", 400)
		return
	}
	v, e := c.exchange(id, req)
	if e != nil {
		http.Error(w, "denied", 403)
		return
	}
	reply(w, v)
}
func (c *Controller) adminHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/localpoll" && r.Method == "POST" {
		var report Report
		if decode(http.MaxBytesReader(w, r.Body, 32768), &report) != nil {
			http.Error(w, "invalid", 400)
			return
		}
		v, e := c.exchange("gateway", report)
		if e != nil {
			http.Error(w, "unavailable", 409)
			return
		}
		reply(w, v)
		return
	}
	var q AdminRequest
	if r.Method != "POST" || decode(http.MaxBytesReader(w, r.Body, 16384), &q) != nil {
		http.Error(w, "invalid", 400)
		return
	}
	v, e := c.admin(r.URL.Path[1:], q)
	if e != nil {
		http.Error(w, e.Error(), 409)
		return
	}
	reply(w, v)
}
