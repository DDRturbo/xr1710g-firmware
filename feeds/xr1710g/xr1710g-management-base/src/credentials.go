package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const pendingPath = "/etc/xr1710g/oobe-pending"
const completedPath = "/etc/xr1710g/oobe-completed"

const webNamePath = "/etc/xr1710g/web-username"

var webName = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_-]{2,31}$")

func validWebName(name string) bool {
	return webName.MatchString(name) && !strings.EqualFold(name, "root")
}

func setWebName(name string) error {
	if !validWebName(name) {
		return refusal("invalid_username")
	}
	if e := atomicFile(webNamePath, []byte(name+"\n"), 0600); e != nil {
		return e
	}
	return directorySync("/etc/xr1710g")
}

var shadowHash = regexp.MustCompile(`^\$6\$[./0-9A-Za-z]{1,16}\$[./0-9A-Za-z]{86}$`)

func directorySync(dir string) error {
	f, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer f.Close()
	return f.Sync()
}
func credentials(op string, raw []byte) (object, error) {
	var q struct {
		Username   string
		Password   string
		Generation string
		Peer       string
	}
	if strictJSON(raw, &q) != nil || (op != "initialize" && q.Peer != "") {
		return nil, refusal("invalid_argument")
	}
	if (op == "initialize" || op == "rename") && !validWebName(q.Username) {
		return nil, refusal("invalid_username")
	}
	if op != "rename" && (len(q.Password) < 8 || len(q.Password) > 128 || strings.TrimSpace(q.Password) != q.Password ||
		strings.IndexFunc(q.Password, func(r rune) bool { return r < 32 || r > 126 }) >= 0) {
		return nil, refusal("invalid_password")
	}
	// Refuse before even creating the persistent password lock on a factory root.
	if op == "initialize" {
		fw, err := lockOOBEManagement(q.Peer)
		if err != nil {
			return nil, err
		}
		defer fw.Close() // Pin the fw4 generation until all credentials are durable.
	}
	// The lock has a stable inode across atomic shadow replacements.
	lock, e := os.OpenFile("/etc/.pwd.lock", os.O_CREATE|os.O_RDONLY|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return nil, e
	}
	defer lock.Close()
	if e = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return nil, refusal("busy")
	}
	f, e := checkedFile("/etc/shadow", 131072, false)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	if e = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return nil, e
	}
	data, e := io.ReadAll(io.LimitReader(f, 131073))
	if e != nil {
		return nil, e
	}
	if len(data) > 131072 {
		return nil, refusal("shadow_state")
	}
	lines := strings.Split(string(data), "\n")
	index := -1
	var fields []string
	for i, l := range lines {
		if strings.HasPrefix(l, "root:") {
			if index != -1 {
				return nil, refusal("shadow_state")
			}
			index = i
			fields = strings.Split(l, ":")
		}
	}
	if index < 0 || len(fields) != 9 {
		return nil, refusal("shadow_state")
	}
	switch op {
	case "initialize":
		marker, e := checkedFile(pendingPath, 4096, false)
		if e != nil {
			return nil, refusal("oobe_completed")
		}
		marker.Close()
		if _, e = os.Lstat(completedPath); !os.IsNotExist(e) || fields[1] != "" {
			return nil, refusal("oobe_completed")
		}
	case "replace", "rename":
		name, err := fileBytes(webNamePath, 33, true)
		current := strings.TrimSuffix(string(name), "\n")
		if err != nil || !validWebName(current) || !strings.HasPrefix(fields[1], "$") ||
			checksum([]byte(fields[1]+"\n"+current)) != q.Generation {
			return nil, refusal("credentials_changed")
		}
		if op == "rename" {
			if q.Password != "" || current == q.Username {
				return nil, refusal("invalid_username")
			}
			return object{}, setWebName(q.Username)
		}
	default:
		return nil, refusal("invalid_argument")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/openssl", "passwd", "-6", "-stdin")
	cmd.Stdin = strings.NewReader(q.Password + "\n")
	hashed, e := cmd.Output()
	if e != nil {
		return nil, refusal("password_hash_failed")
	}
	hash := string(bytes.TrimSuffix(hashed, []byte("\n")))
	if !shadowHash.MatchString(hash) {
		return nil, refusal("password_hash_failed")
	}
	// Re-check the preimage in case another local password utility replaced it.
	now, e := fileBytes("/etc/shadow", 131072, false)
	if e != nil || !bytes.Equal(now, data) {
		return nil, refusal("credentials_changed")
	}
	// Publish the alias durably while first boot is still locked. Changing the
	// empty shadow entry commits both credentials. An interruption before it is retriable.
	if op == "initialize" {
		if e := setWebName(q.Username); e != nil {
			return nil, e
		}
	}
	fields[1] = hash
	lines[index] = strings.Join(fields, ":")
	if e = atomicFile("/etc/shadow", []byte(strings.Join(lines, "\n")), 0600); e != nil {
		return nil, e
	}
	if e = directorySync("/etc"); e != nil {
		return nil, e
	}
	if op == "initialize" {
		if e = os.Rename(pendingPath, completedPath); e != nil {
			return nil, e
		}
		if e = directorySync("/etc/xr1710g"); e != nil {
			return nil, e
		}
	}
	return object{}, nil
}
