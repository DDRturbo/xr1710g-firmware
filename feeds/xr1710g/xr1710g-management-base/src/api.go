package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// ownerUID is the required owner of trusted files: root on the router. A variable only so
// offline tests (not root) can stage files of their own.
var ownerUID uint32 = 0

func refusal(code string) error { return errors.New(code) }
func checksum(b []byte) string  { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }
func lockedDir(path string) (*os.File, error) {
	f, e := os.OpenFile(path, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if e != nil {
		return nil, refusal("unsafe_directory")
	}
	st, e := f.Stat()
	if e != nil || st.Sys().(*syscall.Stat_t).Uid != ownerUID || st.Mode().Perm()&0022 != 0 {
		f.Close()
		return nil, refusal("unsafe_directory")
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return nil, refusal("busy")
	}
	return f, nil
}
func checkedFile(path string, limit int64, private bool) (*os.File, error) {
	real, e := filepath.EvalSymlinks(filepath.Dir(path))
	// OpenWrt /var is a symlink to /tmp. All trust and import paths use /etc or /tmp.
	if e != nil || real != filepath.Dir(path) {
		return nil, refusal("unsafe_file")
	}
	f, e := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if e != nil {
		return nil, e
	}
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Size() > limit || st.Sys().(*syscall.Stat_t).Uid != ownerUID ||
		st.Sys().(*syscall.Stat_t).Nlink != 1 || st.Mode().Perm()&0022 != 0 || (private && st.Mode().Perm()&0077 != 0) {
		f.Close()
		return nil, refusal("unsafe_file")
	}
	return f, nil
}
func fileBytes(path string, limit int64, private bool) ([]byte, error) {
	f, e := checkedFile(path, limit, private)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil || int64(len(b)) > limit {
		return nil, refusal("unsafe_file")
	}
	return b, nil
}
func atomicFile(path string, b []byte, mode os.FileMode) error {
	tmp, e := os.CreateTemp(filepath.Dir(path), ".xr-api-")
	if e != nil {
		return e
	}
	defer os.Remove(tmp.Name())
	if e = tmp.Chmod(mode); e == nil {
		_, e = tmp.Write(b)
	}
	if e == nil {
		e = tmp.Sync()
	}
	ce := tmp.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(tmp.Name(), path)
}
func strictJSON(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		return refusal("invalid_argument")
	}
	return nil
}
func apiDispatch(group, op string) {
	var result object
	var e error
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 8193))
	if err != nil || len(raw) > 8192 || len(bytes.TrimSpace(raw)) == 0 {
		e = refusal("invalid_argument")
	} else if group == "ssh" {
		result, e = sshAPI(op, raw)
	} else if group == "firmware" {
		result, e = firmwareAPI(op, raw)
	} else {
		result, e = extAPI(group, op, raw)
	}
	if e != nil {
		code := e.Error()
		if len(code) > 48 || strings.Trim(code, "abcdefghijklmnopqrstuvwxyz_0123456789") != "" {
			code = "state_io"
		}
		result = object{"ok": false, "error": code}
		if code == "extension_installed" {
			result["rc"] = 74
			result["valid"] = false
			result["forceable"] = false
		}
	} else {
		result["ok"] = true
	}
	json.NewEncoder(os.Stdout).Encode(result)
}
