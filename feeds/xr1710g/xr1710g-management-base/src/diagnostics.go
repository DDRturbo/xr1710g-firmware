package main

import (
	"context"
	"net"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

var label = regexp.MustCompile("^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")

func targetOK(v string) bool {
	if len(v) == 0 || len(v) > 253 {
		return false
	}
	if net.ParseIP(v) != nil {
		return true
	}
	v = strings.TrimSuffix(v, ".")
	if strings.Trim(v, "0123456789.") == "" {
		return false
	}
	for _, s := range strings.Split(v, ".") {
		if !label.MatchString(s) {
			return false
		}
	}
	return true
}

type cappedOutput struct{ data []byte }

func (w *cappedOutput) Write(b []byte) (int, error) {
	n := len(b)
	if room := 32768 - len(w.data); room > 0 {
		w.data = append(w.data, b[:min(n, room)]...)
	}
	return n, nil
}
func plainOutput(b []byte) string {
	s := strings.ToValidUTF8(string(b), "?")
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, s)
}
func displayOutput(s string) string { return strings.NewReplacer("\n", " ", "\t", " ").Replace(s) }
func boundedCommand(ctx context.Context, exe string, args ...string) (string, error) {
	var out cappedOutput
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Stdout = &out
	cmd.Stderr = &out
	cmd.WaitDelay = 300 * time.Millisecond
	err := cmd.Run()
	return plainOutput(out.data), err
}

var packets = regexp.MustCompile("([0-9]+) packets transmitted, ([0-9]+) (?:packets )?received")
var latency = regexp.MustCompile("= ([0-9.]+)/([0-9.]+)/([0-9.]+)")
var hopLine = regexp.MustCompile("(?m)^\\s*([0-9]+)\\s+([^\\s]+)([^\\n]*)")
var rtt = regexp.MustCompile("([0-9]+(?:\\.[0-9]+)?)\\s*ms")

func routingDiag(op string, raw []byte) (object, error) {
	var q struct {
		Target  string
		Count   int
		MaxHops int `json:"max_hops"`
	}
	if strictJSON(raw, &q) != nil || !targetOK(q.Target) {
		return nil, refusal("invalid_target")
	}
	if op == "ping" {
		if q.Count < 1 || q.Count > 10 {
			return nil, refusal("invalid_count")
		}
		app := "ping"
		if strings.Contains(q.Target, ":") {
			app = "ping6"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		out, err := boundedCommand(ctx, "/bin/busybox", app, "-c", strconv.Itoa(q.Count), "-W", "2", "--", q.Target)
		m := packets.FindStringSubmatch(out)
		if m == nil {
			if ctx.Err() != nil {
				return nil, refusal("diagnostic_timeout")
			}
			return nil, refusal("ping_unavailable")
		}
		sent, _ := strconv.Atoi(m[1])
		recv, _ := strconv.Atoi(m[2])
		if sent == 0 || recv > sent {
			return nil, refusal("ping_unavailable")
		}
		if err != nil && recv != 0 {
			return nil, refusal("ping_unavailable")
		}
		o := object{"target": q.Target, "sent": sent, "received": recv, "loss_percent": float64(sent-recv) * 100 / float64(sent), "min_ms": nil, "avg_ms": nil, "max_ms": nil, "output": displayOutput(out)}
		if m := latency.FindStringSubmatch(out); m != nil {
			for i, k := range []string{"min_ms", "avg_ms", "max_ms"} {
				o[k], _ = strconv.ParseFloat(m[i+1], 64)
			}
		}
		return o, nil
	}
	if q.MaxHops < 1 || q.MaxHops > 30 {
		return nil, refusal("invalid_max_hops")
	}
	app := "traceroute"
	if strings.Contains(q.Target, ":") {
		app = "traceroute6"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	out, err := boundedCommand(ctx, "/bin/busybox", app, "-n", "-q", "1", "-m", strconv.Itoa(q.MaxHops), "-w", "2", "--", q.Target)
	if ctx.Err() != nil {
		return nil, refusal("diagnostic_timeout")
	}
	if err != nil {
		return nil, refusal("traceroute_unavailable")
	}
	hops := []object{}
	for _, m := range hopLine.FindAllStringSubmatch(out, -1) {
		id, _ := strconv.Atoi(m[1])
		row := object{"hop": id, "ip": nil, "rtt_ms": nil}
		if ip := net.ParseIP(m[2]); ip != nil {
			row["ip"] = ip.String()
			if t := rtt.FindStringSubmatch(m[3]); t != nil {
				row["rtt_ms"], _ = strconv.ParseFloat(t[1], 64)
			}
		}
		hops = append(hops, row)
	}
	return object{"target": q.Target, "hops": hops, "output": displayOutput(out)}, nil
}
