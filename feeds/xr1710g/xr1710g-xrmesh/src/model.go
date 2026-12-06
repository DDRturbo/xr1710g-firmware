package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const configDir = "/etc/xrmesh"
const runDir = "/var/run/xrmesh"
const gatewayAddr = "fe80::1710:1"
const port = "9443"

func reject(s string) error { return errors.New(s) }
func randomID() string {
	var b [16]byte
	if _, e := rand.Read(b[:]); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b[:])
}
func fingerprint(pub []byte) string { h := sha256.Sum256(pub); return hex.EncodeToString(h[:]) }
func decode(r io.Reader, v any) error {
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	if e := d.Decode(v); e != nil {
		return reject("invalid_json")
	}
	var extra any
	if e := d.Decode(&extra); e != io.EOF {
		return reject("extra_json")
	}
	return nil
}
func save(path string, v any) error {
	data, e := json.Marshal(v)
	if e != nil {
		return e
	}
	dir := filepath.Dir(path)
	f, e := os.CreateTemp(dir, ".write-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if _, e = f.Write(data); e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		return e
	}
	if e = os.Rename(f.Name(), path); e != nil {
		return e
	}
	d, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer d.Close()
	return d.Sync()
}
func load(path string, v any) error {
	b, e := os.ReadFile(path)
	if e != nil {
		return e
	}
	return decode(bytes.NewReader(b), v)
}

var (
	nameRE = regexp.MustCompile("^[a-zA-Z0-9._-]{1,32}$")
	keyRE  = regexp.MustCompile("^[a-zA-Z0-9._@+-]{16,63}$")
	idRE   = regexp.MustCompile("^[a-f0-9]{64}$")
	macRE  = regexp.MustCompile("^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$")
)

type Profile struct {
	SSID        string `json:"ssid"`
	Key         string `json:"key"`
	Bands       string `json:"bands"`
	Policy      string `json:"policy"`
	Backhaul    string `json:"backhaul"`
	BackhaulKey string `json:"backhaul_key"`
}

func (p Profile) valid() bool {
	if !nameRE.MatchString(p.SSID) || !keyRE.MatchString(p.Key) {
		return false
	}
	switch p.Bands {
	case "2g", "5g", "6g", "2g+5g", "2g+6g", "5g+6g", "2g+5g+6g":
	default:
		return false
	}
	if p.Policy == "wired" {
		return p.Backhaul == "" && p.BackhaulKey == ""
	}
	return (p.Policy == "wireless" || p.Policy == "prefer_wired") && (p.Bands == "2g" || p.Bands == "2g+6g") &&
		nameRE.MatchString(p.Backhaul) && keyRE.MatchString(p.BackhaulKey) && p.Backhaul != p.SSID && p.BackhaulKey != p.Key
}

type Station struct {
	MAC  string `json:"mac"`
	RSSI *int   `json:"dbm,omitempty"`
	Band string `json:"band"`
}
type Report struct {
	Version                   uint64
	Trial                     uint64
	Lease                     string
	Failed                    bool
	Ready                     bool
	Active                    string
	Stations                  []Station
	Signal                    *int
	WireProbeMS, RadioProbeMS *int64
}

func (r Report) valid() bool {
	for _, n := range []*int64{r.WireProbeMS, r.RadioProbeMS} {
		if n != nil && (*n < 0 || *n > 60000) {
			return false
		}
	}
	if len(r.Lease) > 32 || len(r.Stations) > 256 {
		return false
	}
	if r.Active != "" && r.Active != "wire" && r.Active != "radio" && r.Active != "gateway" {
		return false
	}
	if r.Signal != nil && (*r.Signal < -127 || *r.Signal > 0) {
		return false
	}
	for _, s := range r.Stations {
		if !macRE.MatchString(strings.ToLower(s.MAC)) || (s.Band != "2g" && s.Band != "5g" && s.Band != "6g") || s.RSSI != nil && (*s.RSSI < -127 || *s.RSSI > 0) {
			return false
		}
	}
	return true
}

type Offer struct {
	Action  string
	Version uint64
	Lease   string
	Profile *Profile `json:",omitempty"`
}
type Flight struct {
	ID, Lease string
	Version   uint64
}
type Database struct {
	Overrides map[string]NodePolicy
	Version   uint64
	Profile   Profile
	Members   map[string]uint64
	Revoked   map[string]bool
	Flight    *Flight
	Paused    bool
}
type NodePolicy struct {
	Policy string
	Bands  string
}

func perNode(p Profile, overrides map[string]NodePolicy, id string) Profile {
	if v, ok := overrides[id]; ok {
		p.Policy = v.Policy
		p.Bands = v.Bands
		if p.Policy == "wired" {
			p.Backhaul = ""
			p.BackhaulKey = ""
		}
	}
	return p
}

type Snapshot struct {
	ConfirmedVersion uint64
	Parent           string
	ID               string
	Online           bool
	LastSeen         int64
	Report           Report
}
type Inventory struct {
	Version  uint64
	Members  []Snapshot
	Pending  []string
	Paused   bool
	InFlight string
}
