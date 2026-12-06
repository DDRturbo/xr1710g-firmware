package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// Variables (not constants) only so offline tests can use a temporary directory.
var stageRoot = "/tmp/xr1710g-firmware"
var otaNotifications = "/etc/xr1710g/ota-notifications"

// The real flash is done by the hardened wrapper (rc=74 extension interlock, usign
// against firmware-release.pub, platform image check, protected UBI volumes, keep.d).
// Variables only so offline tests can point them at a fake script: tests never flash.
var upgradeWrapper = "/usr/sbin/xr1710g-sysupgrade"
var upgradeDelay = "3" // seconds, so the confirmation reply reaches the browser first

// upgradeHandoff holds one-use web tickets for the wrapper (-W): a root-only 0700
// directory, one 0600 file per ticket naming the SHA-256 of the verified image. The
// wrapper accepts a ticket instead of the wired-SSH session proof, consumes it and
// still runs every other check (usign, board, protected volumes, rc=74 interlock).
var upgradeHandoff = "/var/run/xr1710g-upgrade-handoff"

// startDetached runs the job in its own session. extra become fd 3.. in the child:
// the upgrade lock is passed this way, so it stays held exactly as long as the job runs.
var startDetached = func(extra []*os.File, name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.ExtraFiles = extra
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// The detached job: run the wrapper, log its output, record the outcome. On success
// the wrapper hands over to procd (ubus system sysupgrade) and the router restarts.
const upgradeScript = `umask 077; R=$1; W=$2; D=$3; shift 3
sleep "$D"
out=$("$W" "$@" 2>&1); rc=$?
printf '%s
' "$out" | logger -t xr1710g-upgrade
if [ "$rc" = 0 ]; then printf '{"phase":"flashing"}' >"$R.new"; else printf '{"phase":"failed","rc":%d}' "$rc" >"$R.new"; fi
mv -f "$R.new" "$R"`

type upgradeResult struct {
	Phase string `json:"phase"`
	RC    int    `json:"rc,omitempty"`
}

func copyPrivate(src, dst string, limit int64) error {
	in, e := checkedFile(src, limit, true)
	if e != nil {
		return e
	}
	defer in.Close()
	out, e := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0400)
	if e != nil {
		return e
	}
	if _, e = io.Copy(out, in); e != nil {
		out.Close()
		return e
	}
	return out.Close()
}

// upgradeLock is held (flock, exclusive) by the detached job for its whole life, so a
// second "apply" can never replace the files a running job is about to flash.
func upgradeLock() (*os.File, error) {
	f, e := os.OpenFile(stageRoot+"/upgrade.lock", os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return nil, e
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return nil, refusal("upgrade_in_progress")
	}
	return f, nil
}

// upgradeRecentlyHandedOver: procd owns the flash and the router restarts shortly.
func upgradeRecentlyHandedOver() bool {
	r := upgradeState()
	if r == nil || r.Phase != "flashing" {
		return false
	}
	st, e := os.Stat(stageRoot + "/upgrade/result")
	return e == nil && time.Since(st.ModTime()) < 10*time.Minute
}

// writeHandoff leaves the one-use ticket for the wrapper and returns its name.
func writeHandoff(image string) (string, error) {
	if e := os.Mkdir(upgradeHandoff, 0700); e != nil && !os.IsExist(e) {
		return "", e
	}
	st, e := os.Lstat(upgradeHandoff)
	if e != nil || !st.IsDir() || st.Mode().Perm() != 0700 || int(st.Sys().(*syscall.Stat_t).Uid) != os.Getuid() {
		return "", refusal("unsafe_directory")
	}
	// Only the newest verified image may be flashed: drop any unused ticket.
	old, _ := filepath.Glob(upgradeHandoff + "/*")
	for _, p := range old {
		os.Remove(p)
	}
	var b [32]byte
	if _, e := rand.Read(b[:]); e != nil {
		return "", e
	}
	ticket := hex.EncodeToString(b[:])
	f, e := os.OpenFile(upgradeHandoff+"/"+ticket, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return "", e
	}
	_, e = f.WriteString(image + "\n")
	if ce := f.Close(); e != nil || ce != nil {
		os.Remove(upgradeHandoff + "/" + ticket)
		return "", refusal("state_io")
	}
	return ticket, nil
}

// launchUpgrade hands a verified pair to the wrapper in the background.
func launchUpgrade(s stageIndex, keep bool) error {
	if upgradeRecentlyHandedOver() {
		return refusal("upgrade_in_progress")
	}
	lock, e := upgradeLock()
	if e != nil {
		return e
	}
	defer lock.Close() // the job keeps its own inherited descriptor (and so the lock)
	dir := stageRoot + "/upgrade"
	if e := os.RemoveAll(dir); e != nil {
		return e
	}
	if e := os.Mkdir(dir, 0700); e != nil {
		return e
	}
	image, sig := dir+"/firmware.itb", dir+"/firmware.itb.sig"
	if e := copyPrivate(stageRoot+"/obj-"+s.Image, image, maxImage); e != nil {
		return refusal("unsafe_image")
	}
	if e := copyPrivate(stageRoot+"/obj-"+s.Signature, sig, 1024); e != nil {
		return refusal("unsafe_signature")
	}
	ticket, e := writeHandoff(s.Image)
	if e != nil {
		return e
	}
	return startUpgradeJob(dir, image, sig, ticket, keep, lock)
}

// startUpgradeJob records "starting" and launches the detached job with the web
// ticket ("-W"); "-n" when the owner chose not to keep the current settings.
func startUpgradeJob(dir, image, sig, ticket string, keep bool, lock *os.File) error {
	state, _ := json.Marshal(upgradeResult{Phase: "starting"})
	if e := atomicFile(dir+"/result", state, 0600); e != nil {
		return e
	}
	args := []string{"-c", upgradeScript, "xr1710g-upgrade", dir + "/result", upgradeWrapper, upgradeDelay, "-W", ticket}
	if !keep {
		args = append(args, "-n")
	}
	args = append(args, image, sig)
	extra := []*os.File{}
	if lock != nil {
		extra = append(extra, lock)
	}
	if e := startDetached(extra, "/bin/sh", args...); e != nil {
		os.Remove(upgradeHandoff + "/" + ticket)
		return refusal("upgrade_start_failed")
	}
	return nil
}

func upgradeState() *upgradeResult {
	b, e := fileBytes(stageRoot+"/upgrade/result", 256, true)
	var r upgradeResult
	if e != nil || json.Unmarshal(b, &r) != nil || (r.Phase != "starting" && r.Phase != "flashing" && r.Phase != "failed") {
		return nil
	}
	return &r
}

const releaseTrust = "/etc/xr1710g/trust/firmware-release.pub"
const maxImage = 64 << 20
const boardID = "gemtek,xr1710g-ubi"
const releaseSettings = "/etc/xr1710g/ota-release.json"

var assetName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$`)
var repository = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$`)
var hex64 = regexp.MustCompile("^[a-f0-9]{64}$")

type releaseSpec struct {
	Repo, Channel, Board, Version, Source string
	Manifest                              string `json:"manifest_asset"`
}
type releaseManifest struct {
	Version, Notes, Board, Image, SHA256 string
	Size                                 int64
}
type stageIndex struct {
	Image, Signature, Verified, TokenHash, Binding string
	Keep                                           bool
	Until                                          int64
}
type releaseNotice struct {
	Checked   int64  `json:"checked_at"`
	Version   string `json:"version,omitempty"`
	Notes     string `json:"notes,omitempty"`
	Available bool   `json:"available"`
	Error     string `json:"error,omitempty"`
}

func stageRead() (stageIndex, error) {
	var s stageIndex
	b, e := fileBytes(stageRoot+"/index", 4096, true)
	if os.IsNotExist(e) {
		return s, nil
	}
	if e != nil || strictJSON(b, &s) != nil {
		return s, refusal("staging_state")
	}
	return s, nil
}
func saveIndex(s stageIndex) error {
	b, e := json.Marshal(s)
	if e != nil {
		return e
	}
	return atomicFile(stageRoot+"/index", b, 0600)
}
func getRelease() (releaseSpec, error) {
	var r releaseSpec
	b, e := fileBytes(releaseSettings, 2048, false)
	if e != nil || strictJSON(b, &r) != nil || !repository.MatchString(r.Repo) || r.Board != boardID || !assetName.MatchString(r.Manifest) ||
		!assetName.MatchString(r.Version) || (r.Channel != "latest" && !assetName.MatchString(r.Channel)) || (r.Source != "offline" && r.Source != "github") {
		return r, refusal("release_configuration")
	}
	return r, nil
}
func (r releaseSpec) endpoint(name string) *url.URL {
	host := "github.com"
	if r.Source == "offline" {
		host = "release.xr.invalid"
	}
	prefix := "/" + r.Repo + "/releases/latest/download/"
	if r.Channel != "latest" {
		prefix = "/" + r.Repo + "/releases/download/" + r.Channel + "/"
	}
	return &url.URL{Scheme: "https", Host: host, Path: prefix + name}
}
func (r releaseSpec) allowedURL(u *url.URL, name string) bool {
	if u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Port() != "" || u.RawPath != "" ||
		strings.ContainsAny(u.Path, "\r\n\\") || path.Clean(u.Path) != u.Path {
		return false
	}
	initial := r.endpoint(name)
	if u.Host == initial.Host {
		if u.RawQuery != "" {
			return false
		}
		if u.Path == initial.Path {
			return true
		}
		parts := strings.Split(strings.TrimPrefix(u.Path, "/"+r.Repo+"/releases/download/"), "/")
		return strings.HasPrefix(u.Path, "/"+r.Repo+"/releases/download/") && len(parts) == 2 && assetName.MatchString(parts[0]) && parts[1] == name
	}
	return r.Source == "github" && u.Host == "release-assets.githubusercontent.com" && strings.HasPrefix(u.Path, "/github-production-release-asset-")
}
func (r releaseSpec) fetch(ctx context.Context, name string, limit int64, dst *os.File) error {
	uri := r.endpoint(name)
	for hops := 0; hops < 4; hops++ {
		if !r.allowedURL(uri, name) {
			return refusal("release_redirect")
		}
		host := uri.Hostname()
		address := net.JoinHostPort(host, "443")
		if r.Source == "offline" {
			address = "127.0.0.1:9443"
		} // no DNS and no external route in the test profile
		cmd := exec.CommandContext(ctx, "/usr/bin/openssl", "s_client", "-quiet", "-ign_eof", "-verify_return_error", "-verify_hostname", host,
			"-servername", host, "-CAfile", "/etc/ssl/certs/ca-certificates.crt", "-connect", address)
		cmd.Stdin = strings.NewReader("GET " + uri.RequestURI() + " HTTP/1.1\r\nHost: " + host + "\r\nUser-Agent: XR1710G-OTA\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n")
		stdout, e := cmd.StdoutPipe()
		if e != nil || cmd.Start() != nil {
			return refusal("release_tls")
		}
		br := bufio.NewReaderSize(stdout, 8192)
		// Bound HTTP headers independently of the asset. Reconstruct the reader for net/http.
		var header strings.Builder
		for header.Len() < 16384 {
			line, err := br.ReadSlice('\n')
			if err != nil {
				break
			}
			header.Write(line)
			if string(line) == "\r\n" {
				break
			}
		}
		var resp *http.Response
		if header.Len() <= 16384 && strings.HasSuffix(header.String(), "\r\n\r\n") {
			resp, e = http.ReadResponse(bufio.NewReader(io.MultiReader(strings.NewReader(header.String()), br)), nil)
		}
		stop := func() { stdout.Close(); cmd.Process.Kill(); cmd.Wait() }
		if resp == nil || e != nil {
			stop()
			return refusal("release_tls")
		}
		if resp.StatusCode >= 300 && resp.StatusCode <= 399 {
			to, err := uri.Parse(resp.Header.Get("Location"))
			stop()
			if err != nil || !r.allowedURL(to, name) {
				return refusal("release_redirect")
			}
			uri = to
			continue
		}
		if resp.StatusCode != 200 || resp.ContentLength > limit || resp.Header.Get("Content-Encoding") != "" {
			stop()
			return refusal("release_download")
		}
		n, err := io.Copy(dst, io.LimitReader(resp.Body, limit+1))
		stop()
		if err != nil || n < 1 || n > limit || (resp.ContentLength >= 0 && resp.ContentLength != n) {
			return refusal("release_download")
		}
		return nil
	}
	return refusal("release_redirect")
}
func extensionState() (bool, string, error) {
	db, e := os.ReadFile("/lib/apk/db/installed")
	if e != nil {
		return true, "", refusal("module_state_unavailable")
	}
	kabi := ""
	installed := false
	for _, p := range strings.Split(string(db), "\n\n") {
		name, ver := "", ""
		for _, l := range strings.Split(p, "\n") {
			if strings.HasPrefix(l, "P:") {
				name = l[2:]
			}
			if strings.HasPrefix(l, "V:") {
				ver = l[2:]
			}
		}
		if name == "kernel" {
			kabi = ver
		}
	}
	for _, p := range []string{"/etc/xr1710g/extension-active", "/usr/libexec/xr1710g-modules/extension-installed"} {
		_, err := os.Lstat(p)
		if err == nil {
			installed = true
		} else if !os.IsNotExist(err) {
			return true, kabi, refusal("module_state_unavailable")
		}
	}
	if entries, err := os.ReadDir("/etc/xr1710g/extension.d"); err == nil && len(entries) > 0 {
		installed = true
	} else if err != nil && !os.IsNotExist(err) {
		return true, kabi, refusal("module_state_unavailable")
	}
	if kabi == "" {
		return true, "", refusal("module_state_unavailable")
	}
	return installed, kabi, nil
}
func signCheck(ctx context.Context, msg, sig *os.File) error {
	key, e := checkedFile(releaseTrust, 1024, false)
	if e != nil {
		return refusal("firmware_trust")
	}
	defer key.Close()
	cmd := exec.CommandContext(ctx, "/usr/bin/usign", "-V", "-q", "-p", "/proc/self/fd/3", "-m", "/proc/self/fd/4", "-x", "/proc/self/fd/5")
	cmd.ExtraFiles = []*os.File{key, msg, sig}
	if cmd.Run() != nil {
		return refusal("signature_invalid")
	}
	return nil
}
func (r releaseSpec) manifest(ctx context.Context, tmp string) (releaseManifest, error) {
	var m releaseManifest
	files := []*os.File{}
	defer func() {
		for _, f := range files {
			f.Close()
		}
	}()
	for i, n := range []string{r.Manifest, r.Manifest + ".sig"} {
		f, e := os.CreateTemp(tmp, "release-")
		if e != nil {
			return m, e
		}
		files = append(files, f)
		limit := int64(65536)
		if i == 1 {
			limit = 1024
		}
		if e = r.fetch(ctx, n, limit, f); e != nil {
			return m, e
		}
	}
	if e := signCheck(ctx, files[0], files[1]); e != nil {
		return m, e
	}
	if _, e := files[0].Seek(0, 0); e != nil {
		return m, e
	}
	b, e := io.ReadAll(files[0])
	if e != nil || strictJSON(b, &m) != nil || m.Board != boardID || !assetName.MatchString(m.Version) || !assetName.MatchString(m.Image) ||
		!strings.HasSuffix(m.Image, ".itb") || !hex64.MatchString(m.SHA256) || m.Size <= 0 || m.Size > maxImage || len(m.Notes) > 8192 ||
		strings.ContainsAny(m.Notes, "<>&") || strings.IndexFunc(m.Notes, func(r rune) bool { return r < 32 && r != '\n' && r != '\t' || r == 127 }) >= 0 {
		return m, refusal("release_manifest")
	}
	return m, nil
}
func stageObject(f *os.File, limit int64) (string, error) {
	if _, e := f.Seek(0, 0); e != nil {
		return "", e
	}
	tmp, e := os.CreateTemp(stageRoot, "part-")
	if e != nil {
		return "", e
	}
	defer os.Remove(tmp.Name())
	h := sha256.New()
	n, e := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(f, limit+1))
	ce := tmp.Close()
	if e != nil || ce != nil || n <= 0 || n > limit {
		return "", refusal("upload_size")
	}
	hash := hex.EncodeToString(h.Sum(nil))
	return hash, os.Rename(tmp.Name(), stageRoot+"/obj-"+hash)
}

// A firmware package is the image plus an appended fwtool signature chunk.
const maxPackage = maxImage + 4096

// Variable only so offline tests can use a stand-in; the router ships /usr/bin/fwtool
// (validate_firmware_image uses it too).
var fwtoolPath = "/usr/bin/fwtool"

// splitPackage stages the image and its embedded signature as two objects and
// returns their digests plus the digest of the uploaded package. A file without
// an embedded signature is refused.
func splitPackage(ctx context.Context, f *os.File) (image, signature, pkg string, err error) {
	work, e := os.MkdirTemp(stageRoot, "pkg-")
	if e != nil {
		return "", "", "", e
	}
	defer os.RemoveAll(work)
	img, e := os.OpenFile(work+"/image", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return "", "", "", e
	}
	h := sha256.New()
	n, e := io.Copy(io.MultiWriter(img, h), io.LimitReader(f, maxPackage+1))
	if ce := img.Close(); e != nil || ce != nil || n <= 0 || n > maxPackage {
		return "", "", "", refusal("upload_size")
	}
	pkg = hex.EncodeToString(h.Sum(nil))
	// -s extracts the signature chunk, -t removes it from the image in place.
	if exec.CommandContext(ctx, fwtoolPath, "-q", "-s", work+"/sig", "-t", work+"/image").Run() != nil {
		return "", "", "", refusal("unsigned_image")
	}
	if st, e := os.Stat(work + "/sig"); e != nil || st.Size() <= 0 || st.Size() > 1024 {
		return "", "", "", refusal("unsigned_image")
	}
	for _, part := range []struct {
		name  string
		limit int64
		out   *string
	}{{"image", maxImage, &image}, {"sig", 1024, &signature}} {
		pf, e := os.Open(work + "/" + part.name)
		if e != nil {
			return "", "", "", e
		}
		*part.out, e = stageObject(pf, part.limit)
		pf.Close()
		if e != nil {
			return "", "", "", e
		}
	}
	return image, signature, pkg, nil
}

func discardUnused(s stageIndex) {
	paths, _ := filepath.Glob(stageRoot + "/obj-*")
	for _, p := range paths {
		n := strings.TrimPrefix(filepath.Base(p), "obj-")
		if n != s.Image && n != s.Signature {
			os.Remove(p)
		}
	}
}
func validatePair(ctx context.Context, s stageIndex, keep bool) (string, error) {
	if !hex64.MatchString(s.Image) || !hex64.MatchString(s.Signature) {
		return "", refusal("signed_pair_required")
	}
	// Private content-addressed files, no other writer under the lifecycle and staging locks.
	image, e := checkedFile(stageRoot+"/obj-"+s.Image, maxImage, true)
	if e != nil {
		return "", refusal("unsafe_image")
	}
	defer image.Close()
	sig, e := checkedFile(stageRoot+"/obj-"+s.Signature, 1024, true)
	if e != nil {
		return "", refusal("unsafe_signature")
	}
	defer sig.Close()
	if e = signCheck(ctx, image, sig); e != nil {
		return "", e
	}
	h := sha256.New()
	if _, e = io.Copy(h, image); e != nil || hex.EncodeToString(h.Sum(nil)) != s.Image {
		return "", refusal("image_digest")
	}
	if fileText("/tmp/sysinfo/board_name") != boardID {
		return "", refusal("board_mismatch")
	}
	// The T4 shell probes the active FIT, rootdisk and all three preserved volumes.
	// Keep fd 9 inherited; descriptors 3..8 are used by the platform shell itself.
	cmd := exec.CommandContext(ctx, "/usr/libexec/validate_firmware_image", "/proc/self/fd/9")
	cmd.Env = append(os.Environ(), "SAVE_CONFIG="+boolNum(keep))
	cmd.ExtraFiles = []*os.File{nil, nil, nil, nil, nil, nil, image}
	b, e := cmd.Output()
	var verdict struct {
		Valid bool
		Allow bool `json:"allow_backup"`
		Tests struct {
			Device bool `json:"fwtool_device_match"`
		}
	}
	if e != nil || json.Unmarshal(b, &verdict) != nil || !verdict.Valid || !verdict.Tests.Device || keep && !verdict.Allow {
		return "", refusal("platform_rejected")
	}
	return s.Image, nil
}

type firmwareRequest struct {
	Keep           *bool `json:"keep_config"`
	Token, Binding string
	Enabled        *bool
}

func firmwareAPI(op string, raw []byte) (object, error) {
	var q firmwareRequest
	if strictJSON(raw, &q) != nil {
		return nil, refusal("invalid_argument")
	}
	gate, e := os.Open("/etc/xrmesh-switch")
	if e != nil {
		return nil, refusal("module_state_unavailable")
	}
	defer gate.Close()
	if syscall.Flock(int(gate.Fd()), syscall.LOCK_SH|syscall.LOCK_NB) != nil {
		return nil, refusal("busy")
	}
	blocked, kabi, e := extensionState()
	if e != nil {
		return nil, e
	}
	r, e := getRelease()
	if e != nil {
		return nil, e
	}
	if blocked && op != "status" && op != "set_auto_check" {
		return nil, refusal("extension_installed")
	}
	if op == "status" {
		return firmwareStatus(r, blocked, kabi, time.Now().Unix()), nil
	}
	if e = os.Mkdir(stageRoot, 0700); e != nil && !os.IsExist(e) {
		return nil, e
	}
	l, e := lockedDir(stageRoot)
	if e != nil {
		return nil, e
	}
	defer l.Close()
	st, _ := l.Stat()
	if st.Mode().Perm() != 0700 {
		return nil, refusal("unsafe_directory")
	}
	s, e := stageRead()
	if e != nil {
		return nil, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 145*time.Second)
	defer cancel()
	if op == "set_auto_check" {
		if q.Enabled == nil {
			return nil, refusal("invalid_argument")
		}
		return object{"auto_check": *q.Enabled}, atomicFile(otaNotifications, []byte(boolNum(*q.Enabled)+"\n"), 0600)
	}
	if op == "check_ota" || op == "download_ota" {
		d, e := os.MkdirTemp(stageRoot, "fetch-")
		if e != nil {
			return nil, e
		}
		defer os.RemoveAll(d)
		m, e := r.manifest(ctx, d)
		if op == "check_ota" {
			// The explicit check (button, or the page's own background request when
			// status reports notice_stale) refreshes the cache that status reads.
			saveNotice(r, m, e, time.Now().Unix())
		}
		if e != nil {
			return nil, e
		}
		result := object{"version": m.Version, "notes": m.Notes, "image": m.Image, "sha256": m.SHA256, "bytes": m.Size, "update_available": m.Version != r.Version}
		if op == "check_ota" {
			return result, nil
		}
		img, e := os.CreateTemp(d, "image")
		if e != nil {
			return nil, e
		}
		defer img.Close()
		sig, e := os.CreateTemp(d, "sig")
		if e != nil {
			return nil, e
		}
		defer sig.Close()
		if e = r.fetch(ctx, m.Image, m.Size, img); e != nil {
			return nil, e
		}
		st, _ := img.Stat()
		if st.Size() != m.Size {
			return nil, refusal("image_digest")
		}
		if e = r.fetch(ctx, m.Image+".sig", 1024, sig); e != nil {
			return nil, e
		}
		if e = signCheck(ctx, img, sig); e != nil {
			return nil, e
		}
		defer func() {
			current, err := stageRead()
			if err == nil {
				discardUnused(current)
			}
		}()
		image, e := stageObject(img, maxImage)
		if e != nil || image != m.SHA256 {
			return nil, refusal("image_digest")
		}
		signature, e := stageObject(sig, 1024)
		if e != nil {
			return nil, e
		}
		return result, saveIndex(stageIndex{Image: image, Signature: signature})
	}
	if op == "stage_package" {
		// One uploaded file: the signed image with its usign signature appended by
		// "fwtool -S". Split it here; verify_staged then checks everything as before.
		f, e := checkedFile("/tmp/xr1710g-import/firmware.bin", maxPackage, true)
		if e != nil {
			return nil, refusal("unsafe_file")
		}
		defer f.Close()
		image, signature, pkg, e := splitPackage(ctx, f)
		if e != nil {
			return nil, e
		}
		s.Image, s.Signature, s.Verified, s.TokenHash = image, signature, "", ""
		if e = saveIndex(s); e != nil {
			return nil, e
		}
		discardUnused(s)
		return object{"sha256": pkg}, nil
	}
	if (op != "verify_staged" && op != "apply") || q.Keep == nil || !hex64.MatchString(q.Binding) {
		return nil, refusal("invalid_argument")
	}
	if op == "apply" && (!hex64.MatchString(q.Token) || s.TokenHash != checksum([]byte(q.Token)) || s.Verified != s.Image ||
		s.Keep != *q.Keep || s.Binding != q.Binding || monoSeconds() >= s.Until) {
		return nil, refusal("confirmation_invalid")
	}
	h, e := validatePair(ctx, s, *q.Keep)
	if e != nil {
		return nil, e
	}
	if op == "apply" {
		s.TokenHash = ""
		if e = saveIndex(s); e != nil {
			return nil, e
		}
		if e = launchUpgrade(s, *q.Keep); e != nil {
			return nil, e
		}
		return object{"triggered": true, "sha256": h, "keep_config": *q.Keep, "expected_seconds": 180}, nil
	}
	var token [32]byte
	if _, e = rand.Read(token[:]); e != nil {
		return nil, e
	}
	secret := hex.EncodeToString(token[:])
	s.Verified = h
	s.Keep = *q.Keep
	s.Binding = q.Binding
	s.TokenHash = checksum([]byte(secret))
	s.Until = monoSeconds() + 120
	return object{"verified": true, "sha256": h, "token": secret, "expires_in": 120, "keep_config": *q.Keep}, saveIndex(s)
}

// firmwareStatus is a pure local read: no network access and no file or
// directory creation. notice_stale tells the UI to request check_ota itself.
func firmwareStatus(r releaseSpec, blocked bool, kabi string, now int64) object {
	enabled := fileText(otaNotifications) == "1"
	var s stageIndex
	if st, e := os.Lstat(stageRoot); e == nil && st.IsDir() {
		s, _ = stageRead()
	}
	var notice *releaseNotice
	stale := false
	if enabled && !blocked {
		var cached releaseNotice
		if raw, e := fileBytes(stageRoot+"/notice", 16384, true); e == nil && json.Unmarshal(raw, &cached) == nil && cached.Checked > 0 {
			notice = &cached
		}
		stale = notice == nil || now < notice.Checked || now-notice.Checked >= 86400
	}
	return object{"version": r.Version, "board": r.Board, "kabi": kabi, "repo": r.Repo, "channel": r.Channel, "auto_check": enabled,
		"notice": notice, "notice_stale": stale, "staged_verified": !blocked && s.Verified != "" && s.Verified == s.Image,
		"extension_blocks_upgrade": blocked, "upgrade": upgradeState()}
}

func saveNotice(r releaseSpec, m releaseManifest, err error, now int64) {
	cached := releaseNotice{Checked: now}
	if err != nil {
		cached.Error = "release_check_failed"
	} else {
		cached.Version = m.Version
		cached.Available = m.Version != r.Version
		if cached.Available {
			cached.Notes = m.Notes
		}
	}
	if data, e := json.Marshal(cached); e == nil {
		_ = atomicFile(stageRoot+"/notice", data, 0600)
	}
}

func monoSeconds() int64 {
	var up syscall.Sysinfo_t
	if syscall.Sysinfo(&up) != nil {
		return 1 << 60
	}
	return int64(up.Uptime)
}
