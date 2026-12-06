package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The web upgrade runs the hardened wrapper in the background. Offline tests point
// upgradeWrapper at a fake script: nothing here can flash the test machine.

func TestProductionWrapperIsTheHardenedScript(t *testing.T) {
	if upgradeWrapper != "/usr/sbin/xr1710g-sysupgrade" {
		t.Fatalf("web upgrade must go through the hardened wrapper, got %q", upgradeWrapper)
	}
	if !strings.HasPrefix(upgradeScript, "umask 077;") {
		t.Fatal("the result file must stay private (firmware/status only reads 0600 files)")
	}
	if !strings.Contains(upgradeScript, `"$W" "$@"`) || !strings.Contains(upgradeScript, `sleep "$D"`) {
		t.Fatal("job must delay, then run the wrapper with the given arguments")
	}
}

const testTicket = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func runJob(t *testing.T, rc int, keep bool) (upgradeResult, string) {
	t.Helper()
	dir := t.TempDir()
	argsLog := filepath.Join(dir, "args")
	fake := filepath.Join(dir, "fake-sysupgrade")
	script := "#!/bin/sh\nprintf '%s\n' \"$@\" >" + argsLog + "\necho fake wrapper output\nexit " + strconv.Itoa(rc) + "\n"
	if err := os.WriteFile(fake, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	savedWrapper, savedDelay := upgradeWrapper, upgradeDelay
	upgradeWrapper, upgradeDelay = fake, "0"
	defer func() { upgradeWrapper, upgradeDelay = savedWrapper, savedDelay }()
	if err := startUpgradeJob(dir, dir+"/firmware.itb", dir+"/firmware.itb.sig", testTicket, keep, nil); err != nil {
		t.Fatal(err)
	}
	var r upgradeResult
	for i := 0; i < 100; i++ {
		path := filepath.Join(dir, "result")
		b, err := os.ReadFile(path)
		if err == nil && json.Unmarshal(b, &r) == nil && r.Phase != "starting" {
			if st, _ := os.Stat(path); st.Mode().Perm() != 0600 {
				t.Fatalf("result file mode %v, want 0600", st.Mode().Perm())
			}
			args, _ := os.ReadFile(argsLog)
			return r, string(args)
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("job never finished: %+v", r)
	return r, ""
}

func TestUpgradeJobReportsFlashingAndKeepsSettings(t *testing.T) {
	r, args := runJob(t, 0, true)
	if r.Phase != "flashing" {
		t.Fatalf("got %+v", r)
	}
	if strings.Contains(args, "-n") || !strings.HasSuffix(strings.TrimSpace(args), "firmware.itb.sig") {
		t.Fatalf("keep_config=true must not pass -n: %q", args)
	}
	if !strings.HasPrefix(args, "-W\n"+testTicket+"\n") {
		t.Fatalf("the web job must pass its one-use ticket (-W): %q", args)
	}
}

func TestUpgradeJobDiscardSettingsAndRc74(t *testing.T) {
	r, args := runJob(t, 74, false)
	if r.Phase != "failed" || r.RC != 74 {
		t.Fatalf("rc=74 (local extension installed) must be reported: %+v", r)
	}
	if !strings.HasPrefix(args, "-W\n"+testTicket+"\n-n\n") {
		t.Fatalf("keep_config=false must pass -n after the ticket: %q", args)
	}
}

// Other wrapper failures keep their own code, so the page never mistakes them for
// the extension interlock.
func TestUpgradeJobKeepsOtherExitCodes(t *testing.T) {
	for _, rc := range []int{65, 70, 75, 77} {
		r, _ := runJob(t, rc, true)
		if r.Phase != "failed" || r.RC != rc {
			t.Fatalf("rc=%d must be reported as is: %+v", rc, r)
		}
	}
}

// stageForLaunch prepares a staged image/signature pair and the handoff directory.
func stageForLaunch(t *testing.T) stageIndex {
	t.Helper()
	base := t.TempDir()
	savedRoot, savedHandoff, savedStart, savedOwner := stageRoot, upgradeHandoff, startDetached, ownerUID
	stageRoot, upgradeHandoff, ownerUID = filepath.Join(base, "stage"), filepath.Join(base, "handoff"), uint32(os.Getuid())
	t.Cleanup(func() {
		stageRoot, upgradeHandoff, startDetached, ownerUID = savedRoot, savedHandoff, savedStart, savedOwner
	})
	if err := os.Mkdir(stageRoot, 0700); err != nil {
		t.Fatal(err)
	}
	image, sig := []byte("signed image"), []byte("signature")
	s := stageIndex{Image: checksum(image), Signature: checksum(sig)}
	os.WriteFile(filepath.Join(stageRoot, "obj-"+s.Image), image, 0600)
	os.WriteFile(filepath.Join(stageRoot, "obj-"+s.Signature), sig, 0600)
	return s
}

func TestLaunchWritesOneUseTicketForTheVerifiedImage(t *testing.T) {
	s := stageForLaunch(t)
	var got []string
	startDetached = func(extra []*os.File, name string, args ...string) error {
		got = args
		if len(extra) != 1 {
			t.Fatalf("the job must inherit the upgrade lock, got %d files", len(extra))
		}
		return nil
	}
	if err := launchUpgrade(s, true); err != nil {
		t.Fatal(err)
	}
	i := -1
	for k, a := range got {
		if a == "-W" {
			i = k
		}
	}
	if i < 0 || i+1 >= len(got) || !hex64.MatchString(got[i+1]) {
		t.Fatalf("no ticket passed: %q", got)
	}
	p := filepath.Join(upgradeHandoff, got[i+1])
	b, err := os.ReadFile(p)
	if err != nil || string(b) != s.Image+"\n" {
		t.Fatalf("ticket must name the verified image digest: %q %v", b, err)
	}
	st, _ := os.Stat(p)
	dst, _ := os.Stat(upgradeHandoff)
	if st.Mode().Perm() != 0600 || dst.Mode().Perm() != 0700 {
		t.Fatalf("ticket %v / directory %v must be root-only", st.Mode().Perm(), dst.Mode().Perm())
	}
	// A new launch replaces any unused ticket: only the newest verified image may flash.
	if err := launchUpgrade(s, true); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(filepath.Join(upgradeHandoff, "*")); len(left) != 1 {
		t.Fatalf("exactly one live ticket expected, got %v", left)
	}
}

func TestSecondLaunchIsRefusedWhileAJobRuns(t *testing.T) {
	s := stageForLaunch(t)
	var running *os.File
	// The fake job keeps its inherited copy of the lock, like the detached shell does.
	startDetached = func(extra []*os.File, name string, args ...string) error {
		fd, err := syscall.Dup(int(extra[0].Fd()))
		if err != nil {
			return err
		}
		running = os.NewFile(uintptr(fd), "job-lock")
		return nil
	}
	if err := launchUpgrade(s, true); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(filepath.Join(stageRoot, "upgrade", "firmware.itb"))
	if err := launchUpgrade(s, false); err == nil || err.Error() != "upgrade_in_progress" {
		t.Fatalf("a concurrent second launch must be refused, got %v", err)
	}
	after, err := os.ReadFile(filepath.Join(stageRoot, "upgrade", "firmware.itb"))
	if err != nil || string(after) != string(before) {
		t.Fatal("the running job's files must stay untouched")
	}
	running.Close() // job ended (failed): a new attempt is allowed again
	if err := launchUpgrade(s, true); err != nil {
		t.Fatalf("after the job ended a new launch must work: %v", err)
	}
	// Once procd owns the flash, a second start is refused even without the lock.
	atomicFile(filepath.Join(stageRoot, "upgrade", "result"), []byte(`{"phase":"flashing"}`), 0600)
	if err := launchUpgrade(s, true); err == nil || err.Error() != "upgrade_in_progress" {
		t.Fatalf("launch during flashing must be refused, got %v", err)
	}
}

// A stand-in for "fwtool -q -s SIG -t IMAGE": the test package is IMAGE, then a
// "#SIG:<signature>" line.
const fakeFwtool = `#!/bin/sh
sig=$3; img=$5
grep -q '^#SIG:' "$img" || exit 1
sed -n 's/^#SIG://p' "$img" >"$sig"
sed -i '/^#SIG:/d' "$img"
`

func TestPackageSplitsImageAndEmbeddedSignature(t *testing.T) {
	base := t.TempDir()
	savedRoot, savedTool := stageRoot, fwtoolPath
	stageRoot, fwtoolPath = filepath.Join(base, "stage"), filepath.Join(base, "fwtool")
	defer func() { stageRoot, fwtoolPath = savedRoot, savedTool }()
	os.Mkdir(stageRoot, 0700)
	os.WriteFile(fwtoolPath, []byte(fakeFwtool), 0700)

	write := func(body string) *os.File {
		p := filepath.Join(base, "upload")
		os.WriteFile(p, []byte(body), 0600)
		f, _ := os.Open(p)
		return f
	}
	f := write("image-bytes\n#SIG:untrusted comment\n")
	image, sig, pkg, err := splitPackage(context.Background(), f)
	f.Close()
	if err != nil || !hex64.MatchString(image) || !hex64.MatchString(sig) || !hex64.MatchString(pkg) || image == pkg {
		t.Fatalf("split failed: %v %s %s %s", err, image, sig, pkg)
	}
	b, _ := os.ReadFile(filepath.Join(stageRoot, "obj-"+image))
	if string(b) != "image-bytes\n" {
		t.Fatalf("image without the signature chunk expected, got %q", b)
	}
	if left, _ := filepath.Glob(filepath.Join(stageRoot, "pkg-*")); len(left) != 0 {
		t.Fatalf("work directory left behind: %v", left)
	}

	f = write("image-without-signature\n")
	_, _, _, err = splitPackage(context.Background(), f)
	f.Close()
	if err == nil || err.Error() != "unsigned_image" {
		t.Fatalf("unsigned upload must be refused, got %v", err)
	}
}
