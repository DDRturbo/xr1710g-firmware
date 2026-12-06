package main

import (
	"context"
	"crypto/tls"
	"io"
	"math"
	"net"
	"net/http"
	"strings"
	"time"
)

type speedEndpoint struct{ ID, Name, Host, Address string }

func loadEndpoint(id *string) (speedEndpoint, error) {
	var c struct{ Servers []speedEndpoint }
	b, e := fileBytes("/etc/xr1710g/speedtest-servers.json", 4096, false)
	if e != nil || strictJSON(b, &c) != nil || len(c.Servers) != 1 {
		return speedEndpoint{}, refusal("speedtest_configuration")
	}
	s := c.Servers[0]
	offline := s == (speedEndpoint{"offline", "Offline TLS", "speedtest.xr.invalid", "127.0.0.1:9444"})
	public := s == (speedEndpoint{"cloudflare", "Cloudflare", "speed.cloudflare.com", "speed.cloudflare.com:443"})
	if !offline && !public {
		return s, refusal("speedtest_configuration")
	}
	if id != nil && *id != s.ID {
		return s, refusal("unknown_server")
	}
	return s, nil
}
func speedRun(ctx context.Context, j *diagJob) error {
	s, e := loadEndpoint(nil)
	if e != nil {
		return e
	}
	// Only these fixed destinations can be dialed directly by the base firmware.
	public := s.ID == "cloudflare"
	pingPath, downPath, upPath := "/ping", "/download", "/upload"
	if public {
		pingPath, downPath, upPath = "/__down?bytes=0", "/__down?bytes=8388608", "/__up"
	}
	tr := &http.Transport{DisableCompression: true, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, ServerName: s.Host},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if network != "tcp" || addr != s.Host+":443" {
				return nil, refusal("speedtest_endpoint")
			}
			return (&net.Dialer{}).DialContext(ctx, "tcp4", s.Address)
		}}
	defer tr.CloseIdleConnections()
	cl := http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	request := func(method, path string, body io.Reader, upload, limit int64) (int64, float64, error) {
		req, e := http.NewRequestWithContext(ctx, method, "https://"+s.Host+path, body)
		if e != nil {
			return 0, 0, e
		}
		req.ContentLength = upload
		start := time.Now()
		resp, e := cl.Do(req)
		if e != nil {
			return 0, 0, e
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 || resp.ContentLength > limit {
			return 0, 0, refusal("speedtest_response")
		}
		n, e := io.Copy(io.Discard, io.LimitReader(resp.Body, limit+1))
		seconds := time.Since(start).Seconds()
		if e != nil || n > limit || (resp.ContentLength >= 0 && n != resp.ContentLength) || seconds <= 0 {
			return 0, 0, refusal("speedtest_transfer")
		}
		return n, seconds, nil
	}
	var sum, jitter, last float64
	for i := 0; i < 3; i++ {
		_, secs, e := request("GET", pingPath, nil, 0, 0)
		if e != nil {
			return e
		}
		ms := secs * 1000
		sum += ms
		if i > 0 {
			jitter += math.Abs(ms - last)
		}
		last = ms
	}
	ping := sum / 3
	jitter /= 2
	n, secs, e := request("GET", downPath, nil, 0, 32<<20)
	if e != nil || n == 0 {
		return refusal("speedtest_download")
	}
	down := float64(n) * 8 / 1e6 / secs
	const upload = 1 << 20
	_, secs, e = request("POST", upPath, strings.NewReader(strings.Repeat("0", upload)), upload, 65536)
	if e != nil {
		return e
	}
	up := float64(upload) * 8 / 1e6 / secs
	j.Download = &down
	j.Upload = &up
	j.Ping = &ping
	j.Jitter = &jitter
	return nil
}
