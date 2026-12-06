package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func server(h http.Handler) *http.Server {
	return &http.Server{Handler: h, ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 5 * time.Second, MaxHeaderBytes: 4096}
}
func gateway() error {
	if os.Geteuid() == 0 {
		return reject("dedicated_service_user_required")
	}
	c, e := openController("/etc/xrmesh-controller")
	if e != nil {
		return e
	}
	cfg, e := tlsConfig("/etc/xrmesh-controller", true)
	if e != nil {
		return e
	}
	l, e := listenPeer()
	if e != nil {
		return e
	}
	defer l.Close()
	return serveGateway(c, cfg, l, "/var/run/xrmesh-controller/admin.sock")
}
func listenPeer() (net.Listener, error) {
	addr := net.JoinHostPort(gatewayAddr+"%br-lan", port)
	lc := net.ListenConfig{Control: func(network, address string, raw syscall.RawConn) error {
		var err error
		e := raw.Control(func(fd uintptr) {
			err = syscall.SetsockoptString(int(fd), syscall.SOL_SOCKET, syscall.SO_BINDTODEVICE, "br-lan")
		})
		if e != nil {
			return e
		}
		return err
	}}
	return lc.Listen(context.Background(), "tcp6", addr)
}
func serveGateway(c *Controller, cfg *tls.Config, l net.Listener, sock string) error {
	os.Remove(sock)
	u, e := net.Listen("unix", sock)
	if e != nil {
		return e
	}
	defer u.Close()
	if e = os.Chmod(sock, 0600); e != nil {
		return e
	}
	errors := make(chan error, 2)
	go func() { errors <- server(http.HandlerFunc(c.adminHTTP)).Serve(u) }()
	peer := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		from, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || !from.Addr().Is6() || !from.Addr().IsLinkLocalUnicast() {
			http.Error(w, "local link required", 403)
			return
		}
		c.peerHTTP(w, r)
	})
	go func() { errors <- server(peer).Serve(tls.NewListener(l, cfg)) }()
	return <-errors
}
func localClient() *http.Client {
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", "/var/run/xrmesh-controller/admin.sock")
	}}
	return &http.Client{Transport: tr, Timeout: 4 * time.Second}
}
func localAgent() error {
	a, e := openAgent(configDir, runDir, true, wirelessRPC)
	if e != nil {
		return e
	}
	cl := localClient()
	for {
		r, e := a.report("gateway")
		if e == nil {
			var o Offer
			if post(cl, "http://local/localpoll", r, &o) == nil {
				_ = a.process(o)
			}
		}
		time.Sleep(2 * time.Second)
	}
}
func post(client *http.Client, url string, in, out any) error {
	b, e := json.Marshal(in)
	if e != nil {
		return e
	}
	res, e := client.Post(url, "application/json", bytes.NewReader(b))
	if e != nil {
		return reject("unreachable")
	}
	defer res.Body.Close()
	if res.StatusCode == 410 {
		return reject("revoked")
	}
	if res.StatusCode != 200 {
		return reject("not_authorized_or_conflict")
	}
	return decode(io.LimitReader(res.Body, 131073), out)
}
func clientOn(dir, zone string) (*http.Client, error) {
	if zone != "wire" && zone != "radio" {
		return nil, reject("invalid_link")
	}
	cfg, e := tlsConfig(dir, false)
	if e != nil {
		return nil, e
	}
	dial := net.Dialer{Timeout: 1200 * time.Millisecond}
	tr := &http.Transport{TLSClientConfig: cfg, DisableKeepAlives: true, TLSHandshakeTimeout: 1500 * time.Millisecond,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dial.DialContext(ctx, "tcp6", net.JoinHostPort(gatewayAddr+"%"+zone, port))
		}}
	return &http.Client{Timeout: 2500 * time.Millisecond, Transport: tr, CheckRedirect: noRedirect}, nil
}
func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
func transfer(zone, method string) error {
	cl, e := clientOn(configDir, zone)
	if e != nil {
		return e
	}
	var in Report
	if e = decode(io.LimitReader(os.Stdin, 32769), &in); e != nil {
		return e
	}
	if method == "hello" {
		var v map[string]bool
		return post(cl, "https://xrmesh-gateway/hello", struct{}{}, &v)
	}
	if method != "poll" {
		return reject("invalid_method")
	}
	var o Offer
	if e = post(cl, "https://xrmesh-gateway/poll", in, &o); e != nil {
		return e
	}
	return json.NewEncoder(os.Stdout).Encode(o)
}
func remote(zone, method string, in Report) (Offer, error) {
	var o Offer
	data, _ := json.Marshal(in)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ip", "netns", "exec", "xrmesh-control", "/usr/sbin/xrmesh", "transfer", zone, method)
	cmd.Stdin = bytes.NewReader(data)
	out, e := cmd.Output()
	if x, ok := e.(*exec.ExitError); ok && x.ExitCode() == 41 {
		return o, reject("revoked")
	}
	if e != nil {
		return o, reject("unavailable")
	}
	if method == "poll" {
		e = decode(bytes.NewReader(out), &o)
	}
	return o, e
}

type measurement struct {
	err error
	ms  *int64
}

func probe(link string) measurement {
	start := time.Now()
	_, e := remote(link, "hello", Report{})
	if e != nil {
		return measurement{err: e}
	}
	ms := time.Since(start).Milliseconds()
	return measurement{ms: &ms}
}
func node() error {
	a, e := openAgent(configDir, runDir, false, wirelessRPC)
	if e != nil {
		return e
	}
	var links Links
	for {
		if _, err := os.Lstat(filepath.Join(configDir, "revoked.json")); !os.IsNotExist(err) {
			if e := isolate(); e != nil {
				return e
			}
			if err != nil {
				return err
			}
			time.Sleep(5 * time.Second)
			continue
		}
		// Parallel probes prevent a failed path from consuming the other path's deadline.
		ch := make(chan measurement, 1)
		go func() { ch <- probe("wire") }()
		rm := probe("radio")
		wm := <-ch
		re, we := rm.err, wm.err
		radio := re == nil
		wire := we == nil
		if (re != nil && re.Error() == "revoked") || (we != nil && we.Error() == "revoked") {
			if e := isolate(); e != nil {
				return e
			}
			if e := save(filepath.Join(configDir, "revoked.json"), true); e != nil {
				return e
			}
			continue
		}
		if a.j.Version == 0 && a.j.Target == 0 && !wire && !radio {
			time.Sleep(2 * time.Second)
			continue
		}
		active := selected()
		p := a.effectivePolicy()
		verify, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		e = exec.CommandContext(verify, "/usr/bin/ucode", "/usr/share/xrmesh/fabric.uc").Run()
		cancel()
		if e != nil {
			_ = isolate()
			return reject("unsafe_node_configuration")
		}
		want := links.choose(p, active, wire, radio)
		if want != "" {
			if e = selectLink(want); e != nil {
				return e
			}
		}
		active = selected()
		r, e := a.report(active)
		if e == nil {
			r.WireProbeMS, r.RadioProbeMS = wm.ms, rm.ms
			path := active
			// A cable may commission/recover a node even before data forwarding is selected.
			if path == "" || path == "radio" && !radio || path == "wire" && !wire {
				if wire {
					path = "wire"
				} else if radio {
					path = "radio"
				}
			}
			if path != "" {
				// Confirm only over the actual selected and policy-eligible data-side uplink.
				r.Ready = r.Ready && path == active && ((p == "prefer_wired") || (p == "wired" && active == "wire") || (p == "wireless" && active == "radio"))
				if o, e := remote(path, "poll", r); e == nil {
					_ = a.process(o)
				}
			}
		}
		time.Sleep(2 * time.Second)
	}
}
func admin(method string) error {
	switch method {
	case "inventory", "approve", "remove", "publish", "retry":
	default:
		return reject("unknown_method")
	}
	var req AdminRequest
	if e := decode(io.LimitReader(os.Stdin, 16385), &req); e != nil {
		return e
	}
	var out json.RawMessage
	if e := post(localClient(), "http://local/"+method, req, &out); e != nil {
		return e
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}
func run(args []string) error {
	syscall.Umask(0077)
	switch {
	case len(args) == 3 && args[0] == "identity":
		return identity(args[1], args[2])
	case len(args) == 2 && args[0] == "fingerprint":
		b, e := os.ReadFile(args[1])
		if e != nil {
			return e
		}
		p, _ := pem.Decode(b)
		if p == nil || p.Type != "CERTIFICATE" {
			return reject("public_certificate_required")
		}
		c, e := x509.ParseCertificate(p.Bytes)
		if e == nil {
			fmt.Println(fingerprint(c.RawSubjectPublicKeyInfo))
		}
		return e
	case len(args) == 3 && args[0] == "transfer":
		return transfer(args[1], args[2])
	case len(args) == 2 && args[0] == "admin" && strings.IndexByte(args[1], '/') < 0:
		return admin(args[1])
	case len(args) == 1 && args[0] == "gateway":
		return gateway()
	case len(args) == 1 && args[0] == "local":
		return localAgent()
	case len(args) == 1 && args[0] == "check-ports":
		return fabricLayout()
	case len(args) == 1 && args[0] == "node":
		return node()
	}
	return reject("invalid_command")
}
func main() {
	if e := run(os.Args[1:]); e != nil {
		fmt.Fprintln(os.Stderr, e)
		if e.Error() == "revoked" {
			os.Exit(41)
		}
		os.Exit(1)
	}
}
