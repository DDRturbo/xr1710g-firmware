package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func fixtureRPC(t *testing.T, root string) RPC {
	return func(method string, q map[string]any) (Status, error) {
		b, _ := json.Marshal(q)
		cmd := exec.Command("chroot", root, "/usr/bin/ucode", "/usr/share/xrmesh/call.uc", method)
		cmd.Stdin = bytes.NewReader(b)
		out, e := cmd.Output()
		var st Status
		if e != nil {
			return st, e
		}
		e = json.Unmarshal(out, &st)
		return st, e
	}
}
func TestFleet(t *testing.T) {
	roots := strings.Split(os.Getenv("XRMESH_GUESTS"), ":")
	if len(roots) != 3 {
		t.Skip("requires three isolated ARM64 roots")
	}
	gw := filepath.Join(roots[0], "etc/xrmesh-controller")
	ctrl, e := openController(gw)
	must(t, e)
	gatewayTLS, e := tlsConfig(gw, true)
	must(t, e)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(ctrl.peerHTTP))
	srv.TLS = gatewayTLS
	srv.StartTLS()
	defer srv.Close()
	bare := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: nil, ServerName: "xrmesh-gateway"}}}
	if _, e := bare.Post(srv.URL+"/hello", "application/json", strings.NewReader("{}")); e == nil {
		t.Fatal("untrusted gateway")
	}
	type peer struct {
		id    string
		agent *Agent
		cl    *http.Client
	}
	peers := []peer{}
	ga, e := openAgent(filepath.Join(roots[0], "etc/xrmesh"), t.TempDir(), true, fixtureRPC(t, roots[0]))
	must(t, e)
	create := func(root string) peer {
		d := filepath.Join(root, "etc/xrmesh")
		cfg, e := tlsConfig(d, false)
		must(t, e)
		id := fingerprint(cfg.Certificates[0].Leaf.RawSubjectPublicKeyInfo)
		cl := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg}, CheckRedirect: noRedirect}
		var ack map[string]bool
		if post(cl, srv.URL+"/hello", struct{}{}, &ack) == nil {
			t.Fatal("unpaired read")
		}
		_, e = ctrl.admin("approve", AdminRequest{ID: id})
		must(t, e)
		must(t, post(cl, srv.URL+"/hello", struct{}{}, &ack))
		a, e := openAgent(d, t.TempDir(), false, fixtureRPC(t, root))
		must(t, e)
		return peer{id, a, cl}
	}
	for _, r := range roots[1:] {
		peers = append(peers, create(r))
	}
	// Even a verified member has no remote admin method.
	res, e := peers[0].cl.Post(srv.URL+"/approve", "application/json", strings.NewReader("{}"))
	must(t, e)
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatal("peer admin")
	}
	// Trusted server but absent client certificate must fail at TLS handshake.
	cfg, e := tlsConfig(peers[0].agent.dir, false)
	must(t, e)
	cfg.Certificates = nil
	unauth := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg}}
	if _, e = unauth.Post(srv.URL+"/poll", "application/json", strings.NewReader("{}")); e == nil {
		t.Fatal("missing client certificate")
	}
	p := Profile{SSID: "house-A", Key: "synthetic-front-01", Policy: "prefer_wired", Bands: "2g", Backhaul: "house-back", BackhaulKey: "synthetic-back-01"}
	overrides := map[string]NodePolicy{peers[1].id: {Policy: "wired", Bands: "2g+5g"}}
	publish := func() {
		_, e := ctrl.admin("publish", AdminRequest{Expected: ctrl.db.Version, Profile: &p, Overrides: overrides})
		must(t, e)
	}
	publish()
	tick := func(i int) Offer {
		var a *Agent
		var o Offer
		var e error
		if i < 0 {
			a = ga
			r, err := a.report("gateway")
			must(t, err)
			o, e = ctrl.exchange("gateway", r)
		} else {
			n := peers[i]
			a = n.agent
			r, err := a.report("wire")
			must(t, err)
			e = post(n.cl, srv.URL+"/poll", r, &o)
		}
		must(t, e)
		must(t, a.process(o))
		return o
	}
	finish := func(i int) {
		node := "gateway"
		if i >= 0 {
			node = peers[i].id
		}
		for j := 0; j < 8; j++ {
			tick(i)
			if ctrl.db.Members[node] == ctrl.db.Version {
				return
			}
		}
		t.Fatalf("did not reach version %d for %d, paused=%v", ctrl.db.Version, i, ctrl.db.Paused)
	}
	finish(-1)
	tick(0)
	if tick(1).Action != "hold" {
		t.Fatal("two active updates")
	}
	finish(0)
	if ctrl.db.Members[peers[1].id] == 1 {
		t.Fatal("offline peer marked done")
	}
	finish(1)
	for _, root := range roots {
		b, e := os.ReadFile(filepath.Join(root, "etc/config/wireless"))
		must(t, e)
		if !bytes.Contains(b, []byte("house-A")) {
			t.Fatal("disk configuration")
		}
	}
	wiredConfig, _ := os.ReadFile(filepath.Join(roots[2], "etc/config/wireless"))
	if !bytes.Contains(wiredConfig, []byte("xrmesh_ap5")) || bytes.Contains(wiredConfig, []byte(p.BackhaulKey)) {
		t.Fatal("wired override or credential scoping")
	}
	stale := AdminRequest{Expected: 0, Profile: &p}
	if _, e = ctrl.admin("publish", stale); e == nil {
		t.Fatal("stale publish")
	}
	t.Log("two uniquely enrolled TLS clients; gateway/leaf/leaf actual UCI confirmation, serialized delivery and offline catch-up")
	p.SSID = "house-B"
	publish()
	tick(-1)
	tick(-1)
	// The gateway update must be witnessed by another authenticated ready node.
	for i := 0; i < 7 && ctrl.db.Members["gateway"] != 2; i++ {
		tick(1)
		tick(-1)
	}
	if ctrl.db.Members["gateway"] != 2 {
		t.Fatal("gateway witness")
	}
	fault := filepath.Join(roots[1], "tmp/fail_reload")
	must(t, os.WriteFile(fault, []byte("1"), 0600))
	tick(0)
	tick(0)
	if !ctrl.db.Paused || ctrl.db.Members[peers[1].id] != 1 {
		t.Fatal("failure did not freeze cohort")
	}
	old, _ := os.ReadFile(filepath.Join(roots[1], "etc/config/wireless"))
	if !bytes.Contains(old, []byte("house-A")) {
		t.Fatal("rollback")
	}
	must(t, os.Remove(fault))
	_, e = ctrl.admin("retry", AdminRequest{Expected: 2})
	must(t, e)
	finish(0)
	finish(1)
	var receipt Offer
	r, e := peers[0].agent.report("wire")
	must(t, e)
	must(t, post(peers[0].cl, srv.URL+"/poll", r, &receipt))
	if receipt.Action != "hold" {
		t.Fatal("duplicate version")
	}
	_, e = ctrl.admin("remove", AdminRequest{ID: peers[0].id})
	must(t, e)
	var ack map[string]bool
	if e = post(peers[0].cl, srv.URL+"/hello", struct{}{}, &ack); e == nil || e.Error() != "revoked" {
		t.Fatal("revocation")
	}
	if e = post(peers[0].cl, srv.URL+"/poll", r, &receipt); e == nil {
		t.Fatal("revoked poll")
	}
	if _, e = ctrl.admin("approve", AdminRequest{ID: peers[0].id}); e == nil {
		t.Fatal("revoked readmission")
	}
	must(t, exec.Command("chroot", roots[1], "/usr/sbin/xrmesh-rejoin").Run())
	peers[0] = create(roots[1])
	finish(0)
	reopened, e := openController(gw)
	must(t, e)
	if reopened.db.Version != 2 || len(reopened.db.Revoked) != 1 {
		t.Fatal("durability")
	}
	inv, e := ctrl.admin("inventory", AdminRequest{})
	must(t, e)
	public, _ := json.Marshal(inv)
	if bytes.Contains(public, []byte(p.Key)) || bytes.Contains(public, []byte(p.BackhaulKey)) {
		t.Fatal("inventory secret")
	}
	// Lose both controller responses and the node worker after a real trial is submitted.
	p.SSID = "house-C"
	publish()
	for j := 0; j < 12 && ctrl.db.Members["gateway"] != 3; j++ {
		tick(-1)
		tick(1)
		time.Sleep(180 * time.Millisecond)
	}
	if ctrl.db.Members["gateway"] != 3 {
		t.Fatal("gateway failed prior to partition")
	}
	// The witness node might have claimed this version first. Complete it before the other leaf.
	if ctrl.db.Flight != nil && ctrl.db.Flight.ID == peers[1].id {
		finish(1)
	}
	tick(0)
	f := ctrl.db.Flight
	if f == nil || f.ID != peers[0].id {
		t.Fatal("missing flight")
	}
	afterRestart, e := openController(gw)
	must(t, e)
	if afterRestart.db.Flight == nil || *afterRestart.db.Flight != *f {
		t.Fatal("lost persisted flight")
	}
	oldAgent := peers[0].agent
	peers[0].agent, e = openAgent(oldAgent.dir, oldAgent.run, false, oldAgent.rpc)
	must(t, e)
	time.Sleep(46 * time.Second)
	restored, _ := os.ReadFile(filepath.Join(roots[1], "etc/config/wireless"))
	if !bytes.Contains(restored, []byte("house-B")) {
		t.Fatal("unconfirmed partition rollback")
	}
	tick(0)
	if !ctrl.db.Paused {
		t.Fatal("unchecked offline trial")
	}
	_, e = ctrl.admin("retry", AdminRequest{Expected: 3})
	must(t, e)
	finish(0)
	finish(1)
	t.Log("per-leaf pure wired dual band without backhaul secret; 45s real unconfirmed partition, durable flight/restarted agent, old SSID restored then convergence")
	t.Log("authenticated gateway witness; reload failure restored predecessor and stopped rollout; retry, durable receipt, revocation and new identity rejoin")
}
func TestLinkSelection(t *testing.T) {
	var l Links
	if l.choose("wired", "radio", false, true) != "wire" || l.choose("wireless", "wire", true, false) != "radio" {
		t.Fatal("fixed policy")
	}
	l = Links{}
	for i, step := range []struct {
		active      string
		wire, radio bool
		want        string
	}{
		{"wire", false, true, "wire"}, {"wire", false, true, "radio"}, {"radio", true, true, "radio"}, {"radio", false, true, "radio"},
		{"radio", true, true, "radio"}, {"radio", true, true, "radio"}, {"radio", true, true, "wire"}, {"wire", false, false, "wire"},
	} {
		if got := l.choose("prefer_wired", step.active, step.wire, step.radio); got != step.want {
			t.Fatal(i, got)
		}
	}
}

func TestLinkLocalTLS(t *testing.T) {
	d := os.Getenv("XRMESH_TLS_DIR")
	if d == "" {
		t.Skip("requires link-local test namespace")
	}
	mode := os.Getenv("XRMESH_TLS_MODE")
	if mode == "server" {
		cfg, e := tlsConfig(d, true)
		must(t, e)
		ln, e := listenPeer()
		must(t, e)
		c, e := openController(d)
		must(t, e)
		t.Fatal(serveGateway(c, cfg, ln, filepath.Join(d, "admin.sock")))
	}
	cl, e := clientOn(d, mode)
	must(t, e)
	var out map[string]bool
	must(t, post(cl, "https://xrmesh-gateway/hello", struct{}{}, &out))
	if !out["ok"] {
		t.Fatal("no ack")
	}
}
