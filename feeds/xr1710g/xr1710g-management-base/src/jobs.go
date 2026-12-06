package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"golang.org/x/sys/unix"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const extDir = "/tmp/xr1710g-api2"
const webctl = "/usr/sbin/xr1710g-webctl"
const iperf = "/usr/bin/iperf3"

func monoMillis() int64 {
	var t unix.Timespec
	if unix.ClockGettime(unix.CLOCK_BOOTTIME, &t) != nil {
		panic("monotonic_clock")
	}
	return t.Sec*1000 + t.Nsec/1000000
}
func extID() (string, error) {
	var b [16]byte
	_, e := rand.Read(b[:])
	return hex.EncodeToString(b[:]), e
}
func extLock(name string) (*os.File, error) {
	if e := os.Mkdir(extDir, 0700); e != nil && !os.IsExist(e) {
		return nil, e
	}
	s, e := os.Lstat(extDir)
	if e != nil || !s.IsDir() || s.Mode().Perm() != 0700 || s.Sys().(*syscall.Stat_t).Uid != 0 {
		return nil, refusal("unsafe_directory")
	}
	f, e := os.OpenFile(extDir+"/"+name+".lock", os.O_CREATE|os.O_RDONLY|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return nil, e
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return nil, refusal("busy")
	}
	return f, nil
}

// noJobState reports that no job of this kind has run since boot.
func noJobState(dir, kind string) bool {
	_, e := os.Lstat(dir + "/" + kind + ".lock")
	return os.IsNotExist(e)
}
func readState(path string, v any) error {
	b, e := fileBytes(path, 65536, true)
	if e != nil {
		return e
	}
	return strictJSON(b, v)
}
func saveState(path string, v any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	return atomicFile(path, b, 0600)
}
func spawnWorker(kind, id string) error {
	cmd := exec.Command(webctl, "ext-worker", kind, id)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if e := cmd.Start(); e != nil {
		return e
	}
	return cmd.Process.Release()
}
func sessionOwns(binding string) bool {
	if len(binding) != 64 {
		return false
	}
	b, e := os.ReadFile(sessionDir + "/session")
	if e != nil {
		return false
	}
	var s struct{ Sid string }
	return json.Unmarshal(b, &s) == nil && len(s.Sid) == 32 && checksum([]byte("diag:"+s.Sid)) == binding
}

type diagJob struct {
	ID, Owner, Phase, Mode, BindIP, Target, Name string
	Port, Duration                               int
	Until                                        int64
	Result                                       any
	Download, Upload, Ping, Jitter               *float64
}

func jobPath(kind string) string { return extDir + "/" + kind + ".json" }
func loadJob(kind string) (diagJob, error) {
	var j diagJob
	e := readState(jobPath(kind), &j)
	if os.IsNotExist(e) {
		j.Phase = "idle"
		return j, nil
	}
	return j, e
}

type diagRequest struct {
	Binding  string
	Mode     *string
	Port     *int
	Target   *string
	Duration *int
	ServerID *string `json:"server_id"`
	ID       *string
}

func iperfPresent() bool {
	s, e := os.Stat(iperf)
	return e == nil && s.Mode().IsRegular() && s.Mode().Perm()&0111 != 0
}
func jobView(kind string, j diagJob) (object, error) {
	if kind == "speedtest" {
		active, _, e := extensionState()
		if e != nil {
			return nil, e
		}
		code, _ := j.Result.(string)
		return object{"id": optionalText(j.ID), "phase": j.Phase, "extension_active": active, "download_mbps": j.Download, "upload_mbps": j.Upload, "ping_ms": j.Ping, "jitter_ms": j.Jitter, "server_name": optionalText(j.Name), "error_code": optionalText(code)}, nil
	}
	present := iperfPresent()
	var reason, port any
	if !present {
		reason = "iperf3_not_installed"
	}
	if j.Port != 0 {
		port = j.Port
	}
	remaining := int64(0)
	if j.Phase == "running" {
		remaining = max(0, (j.Until-monoMillis()+999)/1000)
	}
	return object{"supported": present, "reason": reason, "running": j.Phase == "running", "mode": optionalText(j.Mode), "bind_ip": optionalText(j.BindIP), "port": port, "remaining_seconds": remaining, "result": j.Result}, nil
}
func optionalText(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func iperfPrepare(j *diagJob, q diagRequest) error {
	if !iperfPresent() {
		return refusal("iperf3_not_installed")
	}
	if q.Mode == nil || (*q.Mode != "server" && *q.Mode != "client") {
		return refusal("invalid_mode")
	}
	j.Mode = *q.Mode
	j.Port = 5201
	if q.Port != nil {
		j.Port = *q.Port
	}
	if j.Port < 5201 || j.Port > 5210 {
		return refusal("invalid_port")
	}
	j.Duration = 30
	if q.Duration != nil {
		j.Duration = *q.Duration
	}
	limit := 30
	if j.Mode == "server" {
		limit = 300
	}
	if j.Duration < 1 || j.Duration > limit {
		return refusal("invalid_duration")
	}
	iface, e := net.InterfaceByName("br-lan")
	if e != nil || iface.Flags&net.FlagUp == 0 {
		return refusal("lan_unavailable")
	}
	addrs, e := iface.Addrs()
	if e != nil {
		return refusal("lan_unavailable")
	}
	for _, a := range addrs {
		ip, sub, e := net.ParseCIDR(a.String())
		if e != nil || ip.To4() == nil || !ip.IsGlobalUnicast() {
			continue
		}
		if j.Mode == "server" {
			if q.Target != nil {
				return refusal("invalid_target")
			}
			j.BindIP = ip.String()
			break
		}
		if q.Target == nil {
			return refusal("invalid_target")
		}
		dst := net.ParseIP(*q.Target).To4()
		if dst == nil || !dst.IsPrivate() || !sub.Contains(dst) || dst.Equal(sub.IP) {
			continue
		}
		end := append(net.IP(nil), sub.IP.To4()...)
		for i := range end {
			end[i] |= ^sub.Mask[i]
		}
		if dst.Equal(end) {
			continue
		}
		for _, local := range addrs {
			li, _, _ := net.ParseCIDR(local.String())
			if dst.Equal(li) {
				return refusal("invalid_target")
			}
		}
		j.Target = dst.String()
		j.BindIP = ip.String()
		break
	}
	if j.BindIP == "" {
		return refusal("lan_target_required")
	}
	if j.Mode == "server" {
		sockets, e := listeners()
		if e != nil {
			return e
		}
		for _, s := range sockets {
			if s.port == fmt.Sprintf("%04X", j.Port) {
				return refusal("port_conflict")
			}
		}
	}
	return nil
}
func jobAPI(op string, raw []byte) (object, error) {
	var q diagRequest
	if strictJSON(raw, &q) != nil || !sessionOwns(q.Binding) {
		return nil, refusal("session_required")
	}
	kind, action, _ := strings.Cut(op, "_")
	if action == "status" && noJobState(extDir, kind) {
		// A status query never creates the runtime directory or lock file.
		return jobView(kind, diagJob{Phase: "idle"})
	}
	l, e := extLock(kind)
	if e != nil {
		return nil, e
	}
	defer l.Close()
	j, e := loadJob(kind)
	if e != nil {
		return nil, e
	}
	if action == "status" {
		if j.Owner != q.Binding {
			j = diagJob{Phase: "idle"}
		}
		return jobView(kind, j)
	}
	if action == "stop" || action == "cancel" {
		if j.Owner != q.Binding || (kind == "speedtest" && (q.ID == nil || *q.ID != j.ID)) {
			return nil, refusal("unknown_ticket")
		}
		if j.Phase == "running" {
			if e = atomicFile(extDir+"/"+kind+".cancel", []byte(j.ID), 0600); e != nil {
				return nil, e
			}
			l.Close()
			end := time.Now().Add(3 * time.Second)
			for time.Now().Before(end) {
				latest, e := loadJob(kind)
				if e != nil {
					return nil, e
				}
				if latest.ID != j.ID {
					return nil, refusal("unknown_ticket")
				}
				if latest.Phase != "running" {
					return jobView(kind, latest)
				}
				time.Sleep(25 * time.Millisecond)
			}
			return nil, refusal("stop_unconfirmed")
		}
		return jobView(kind, j)
	}
	if action != "start" {
		return nil, refusal("invalid_argument")
	}
	if j.Phase == "running" && monoMillis() < j.Until+1500 {
		return nil, refusal("busy")
	}
	j = diagJob{Owner: q.Binding, Phase: "running", Duration: 30}
	j.ID, e = extID()
	if e != nil {
		return nil, e
	}
	if kind == "iperf" {
		e = iperfPrepare(&j, q)
	} else {
		var server speedEndpoint
		server, e = loadEndpoint(q.ServerID)
		j.Name = server.Name
	}
	if e != nil {
		return nil, e
	}
	j.Until = monoMillis() + int64(j.Duration)*1000
	if e = saveState(jobPath(kind), &j); e != nil {
		return nil, e
	}
	if e = spawnWorker(kind, j.ID); e != nil {
		j.Phase = "failed"
		j.Result = "worker_unavailable"
		saveState(jobPath(kind), &j)
		return nil, refusal("worker_unavailable")
	}
	if kind == "iperf" && j.Mode == "server" {
		// Confirm the new child owns the expected listening socket before reporting it.
		l.Close()
		end := time.Now().Add(2 * time.Second)
		for time.Now().Before(end) {
			if fileText(extDir+"/iperf.ready") == j.ID {
				return jobView(kind, j)
			}
			current, err := loadJob(kind)
			if err != nil {
				return nil, err
			}
			if current.ID != j.ID || current.Phase != "running" {
				return nil, refusal("iperf_listen_failed")
			}
			time.Sleep(20 * time.Millisecond)
		}
		atomicFile(extDir+"/iperf.cancel", []byte(j.ID), 0600)
		return nil, refusal("iperf_listen_failed")
	}
	return jobView(kind, j)
}
func iperfRun(ctx context.Context, j *diagJob) error {
	args := []string{"-4", "--bind-dev", "br-lan", "-B", j.BindIP, "-p", strconv.Itoa(j.Port)}
	if j.Mode == "server" {
		args = append(args, "-s", "-1")
	} else {
		args = append(args, "-c", j.Target, "-t", strconv.Itoa(j.Duration))
	}
	var out cappedOutput
	cmd := exec.CommandContext(ctx, iperf, args...)
	cmd.Stdout = &out
	cmd.Stderr = &out
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	cmd.WaitDelay = 200 * time.Millisecond
	if err := cmd.Start(); err != nil {
		return err
	}
	if j.Mode == "server" {
		ip := net.ParseIP(j.BindIP).To4()
		address := fmt.Sprintf("%02X%02X%02X%02X", ip[3], ip[2], ip[1], ip[0])
		end := time.Now().Add(1500 * time.Millisecond)
		ready := false
		for !ready && time.Now().Before(end) && ctx.Err() == nil {
			sockets, _ := listeners()
			own := held(cmd.Process.Pid, iperf)
			for _, s := range sockets {
				if s.port == fmt.Sprintf("%04X", j.Port) && s.address == address && own["socket:["+s.inode+"]"] {
					ready = true
					break
				}
			}
			if !ready {
				time.Sleep(20 * time.Millisecond)
			}
		}
		if !ready || atomicFile(extDir+"/iperf.ready", []byte(j.ID), 0600) != nil {
			cmd.Process.Kill()
			cmd.Wait()
			return refusal("iperf_listen_failed")
		}
	}
	err := cmd.Wait()
	j.Result = displayOutput(plainOutput(out.data))
	return err
}
func diagWorker(kind, id string) {
	j, e := loadJob(kind)
	if e != nil || j.ID != id || j.Phase != "running" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(j.Until-monoMillis())*time.Millisecond)
	defer cancel()
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		tick := time.NewTicker(80 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if !sessionOwns(j.Owner) || fileText(extDir+"/"+kind+".cancel") == id {
					cancel()
					return
				}
			}
		}
	}()
	if kind == "iperf" {
		e = iperfRun(ctx, &j)
	} else {
		e = speedRun(ctx, &j)
	}
	cause := ctx.Err()
	cancel()
	<-stopped
	switch {
	case cause == context.Canceled:
		j.Phase = "cancelled"
	case e == nil || (kind == "iperf" && j.Mode == "server" && cause == context.DeadlineExceeded):
		j.Phase = "complete"
	default:
		j.Phase = "failed"
		if kind == "speedtest" {
			j.Result = "speedtest_failed"
			if cause == context.DeadlineExceeded {
				j.Result = "speedtest_timeout"
			}
		} else if j.Result == "" {
			j.Result = "iperf_failed"
		}
	}
	// A later job can never be completed by an older worker.
	for range 100 {
		l, le := extLock(kind)
		if le == nil {
			old, err := loadJob(kind)
			if err == nil && old.ID == id {
				saveState(jobPath(kind), &j)
			}
			l.Close()
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}
