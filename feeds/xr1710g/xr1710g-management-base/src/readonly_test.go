package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Issue 3: read-only status calls must not create runtime directories or files
// and must not contact the network (firmwareStatus has no network path at all).

func TestFirmwareStatusHasNoSideEffects(t *testing.T) {
	base := t.TempDir()
	stageRoot = filepath.Join(base, "stage")
	otaNotifications = filepath.Join(base, "ota-notifications")
	if err := os.WriteFile(otaNotifications, []byte("1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	r := releaseSpec{Repo: "o/r", Channel: "latest", Board: boardID, Version: "1.0", Source: "github", Manifest: "m.json"}

	out := firmwareStatus(r, false, "kabi", 1_000_000)
	if _, err := os.Lstat(stageRoot); !os.IsNotExist(err) {
		t.Fatalf("status created %s (err=%v)", stageRoot, err)
	}
	if out["notice"] != (*releaseNotice)(nil) || out["notice_stale"] != true {
		t.Fatalf("missing cache must be reported stale without fetching: %#v", out)
	}
	if out["staged_verified"] != false || out["auto_check"] != true {
		t.Fatalf("unexpected status: %#v", out)
	}

	// Auto check disabled: never stale, still nothing created.
	os.WriteFile(otaNotifications, []byte("0\n"), 0600)
	out = firmwareStatus(r, false, "kabi", 1_000_000)
	if out["notice_stale"] != false {
		t.Fatalf("disabled auto check must not be stale: %#v", out)
	}
	// An installed extension blocks the notice entirely (rc=74 contract unchanged elsewhere).
	os.WriteFile(otaNotifications, []byte("1\n"), 0600)
	out = firmwareStatus(r, true, "kabi", 1_000_000)
	if out["notice_stale"] != false || out["extension_blocks_upgrade"] != true {
		t.Fatalf("blocked status: %#v", out)
	}
	if _, err := os.Lstat(stageRoot); !os.IsNotExist(err) {
		t.Fatalf("status created %s", stageRoot)
	}
}

func TestJobStatusWithoutStateCreatesNothing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "api2")
	for _, kind := range []string{"iperf", "speedtest"} {
		if !noJobState(dir, kind) {
			t.Fatalf("%s: expected no state", kind)
		}
	}
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		t.Fatalf("query created %s", dir)
	}
	os.MkdirAll(dir, 0700)
	os.WriteFile(filepath.Join(dir, "iperf.lock"), nil, 0600)
	if noJobState(dir, "iperf") {
		t.Fatal("existing lock must be honoured")
	}
}

// The cached release notice keeps the notes, so the update card can show them
// after a reload without going online again. (firmwareStatus only reads a
// root-owned cache, so the written file is checked directly here.)
func TestReleaseNoticeKeepsNotes(t *testing.T) {
	stageRoot = filepath.Join(t.TempDir(), "stage")
	if err := os.Mkdir(stageRoot, 0700); err != nil {
		t.Fatal(err)
	}
	r := releaseSpec{Repo: "o/r", Channel: "latest", Board: boardID, Version: "1.0", Source: "github", Manifest: "m.json"}
	read := func() (n releaseNotice) {
		raw, err := os.ReadFile(filepath.Join(stageRoot, "notice"))
		if err != nil || len(raw) > 16384 || json.Unmarshal(raw, &n) != nil {
			t.Fatalf("notice file: %v %q", err, raw)
		}
		return
	}
	// Longest notes a manifest may carry (8192 bytes) still fit the status read limit.
	long := strings.Repeat("- note\n", 8192/len("- note\n"))
	saveNotice(r, releaseManifest{Version: "2.0", Notes: long}, nil, 1_000_000)
	if n := read(); !n.Available || n.Version != "2.0" || n.Notes != long {
		t.Fatalf("notice: %#v", n)
	}
	// Same version as installed: no notes are kept.
	saveNotice(r, releaseManifest{Version: "1.0", Notes: "old"}, nil, 1_000_200)
	if n := read(); n.Available || n.Notes != "" {
		t.Fatalf("up-to-date notice: %#v", n)
	}
}
