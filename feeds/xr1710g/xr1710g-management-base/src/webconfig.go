package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

const webConfig = "/etc/config/uhttpd"

func cleanManagementChanges() bool {
	for _, pkg := range []string{"uhttpd", "rpcd"} {
		changes, err := run("/sbin/uci", "-q", "changes", pkg)
		if err != nil || changes != "" {
			return false
		}
		if _, err = os.Lstat("/var/run/uci/" + pkg); !os.IsNotExist(err) {
			return false
		}
	}
	return true
}

// UCI also searches its default delta directory with -c, -P or -t. Render
// under a private, freshly named package so no other caller's "uhttpd"
// changes can be imported or committed by this operation.
func renderWebState(original []byte, value string) ([]byte, error) {
	dir, err := os.MkdirTemp("/tmp", "xrweb")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	alias := filepath.Base(dir)
	delta := filepath.Join(dir, "delta")
	if err = os.Mkdir(delta, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, alias)
	if err = os.WriteFile(path, original, 0600); err != nil {
		return nil, err
	}
	uci := func(args ...string) (string, error) {
		prefix := []string{"-q", "-c", dir, "-C", "/dev/null", "-t", delta}
		return run("/sbin/uci", append(prefix, args...)...)
	}
	if changes, e := uci("changes", alias); e != nil || changes != "" {
		return nil, errors.New("management_configuration_pending")
	}
	if _, err = uci("set", alias+".main.enabled="+value); err != nil {
		return nil, err
	}
	if _, err = uci("commit", alias); err != nil {
		return nil, err
	}
	if actual, e := uci("get", alias+".main.enabled"); e != nil || actual != value {
		return nil, errors.New("web_state_unconfirmed")
	}
	return os.ReadFile(path)
}

// Publish only if the on-disk configuration is still the captured version.
// A failed transition uses the same operation to restore its exact predecessor.
func replaceWebConfig(expected, next []byte) error {
	f, err := os.OpenFile(webConfig, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > 65536 || st.Mode().Perm()&0022 != 0 || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Sys().(*syscall.Stat_t).Nlink != 1 {
		return errors.New("management_configuration")
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return errors.New("busy")
	}
	current, err := io.ReadAll(io.LimitReader(f, 65537))
	if err != nil || !bytes.Equal(current, expected) {
		return errors.New("configuration_changed")
	}
	tmp, err := os.CreateTemp("/etc/config", ".xrweb-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = tmp.Chmod(st.Mode().Perm()); err == nil {
		_, err = tmp.Write(next)
	}
	if err == nil {
		err = tmp.Sync()
	}
	closed := tmp.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	attached, err := os.Lstat(webConfig)
	if err != nil || !os.SameFile(st, attached) {
		return errors.New("configuration_changed")
	}
	return os.Rename(tmp.Name(), webConfig)
}
