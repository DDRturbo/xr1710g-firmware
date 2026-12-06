package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestMakeLinkIDs(t *testing.T) {
	d := os.Getenv("XRMESH_TEST_IDS")
	if d == "" {
		t.Skip("namespace fixture")
	}
	must(t, os.Mkdir(d, 0700))
	must(t, identity(filepath.Join(d, "gw"), "gateway"))
	pub, e := os.ReadFile(filepath.Join(d, "gw", "identity.pem"))
	must(t, e)
	c, e := openController(filepath.Join(d, "gw"))
	must(t, e)
	for _, n := range []string{"node1", "node2"} {
		dir := filepath.Join(d, n)
		must(t, identity(dir, "node"))
		must(t, os.WriteFile(filepath.Join(dir, "gateway.pem"), pub, 0644))
		cfg, e := tlsConfig(dir, false)
		must(t, e)
		id := fingerprint(cfg.Certificates[0].Leaf.RawSubjectPublicKeyInfo)
		c.hello(id)
		_, e = c.admin("approve", AdminRequest{ID: id})
		must(t, e)
	}
}
func TestPolicyWatch(t *testing.T) {
	file := os.Getenv("XRMESH_WATCH")
	if file == "" {
		t.Skip("namespace fixture")
	}
	var l Links
	probe := func(link string) bool {
		cmd := exec.Command("ip", "netns", "exec", os.Getenv("XRMESH_CONTROL"), os.Args[0], "-test.run", "^TestLinkLocalTLS$")
		cmd.Env = append(os.Environ(), "XRMESH_TLS_MODE="+link)
		return cmd.Run() == nil
	}
	for {
		ch := make(chan bool, 1)
		go func() { ch <- probe("wire") }()
		radio := probe("radio")
		wire := <-ch
		want := l.choose("prefer_wired", selected(), wire, radio)
		if want != "" {
			must(t, selectLink(want))
		}
		must(t, os.WriteFile(file+".new", []byte(selected()), 0600))
		must(t, os.Rename(file+".new", file))
		time.Sleep(250 * time.Millisecond)
	}
}
