// SPDX-License-Identifier: MIT

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// rsyncPath turns a local path into the form the rsync binary understands.
//
// On Windows rsync is a Cygwin (cwRsync) or MSYS2 program, and it reads
// "C:\Users\..." as host "C" plus a remote path: it tries ssh and fails
// ("Could not resolve hostname c"); "C:/Users/..." gives "The source and
// destination cannot both be remote". Every local copy failed — on Windows
// RsyncGUI could not copy anything (found 08/10/2026: the tests that run the
// real rsync had always been skipped there for lack of rsync).
//
// The two families mount drives differently (/cygdrive/c for Cygwin, /c for
// MSYS2). /proc/cygdrive/c works with both, but it is a symbolic link, and a
// recent rsync (seen with 3.5.2, 29/12/2026) refuses a destination that goes
// through one: "change_dir#1 ... failed". So the real prefix is used.
// Elsewhere the path is unchanged.
func rsyncPath(p string) string {
	if runtime.GOOS != "windows" {
		return p
	}
	prefix := procCygdrive
	if bin, err := exec.LookPath("rsync"); err == nil {
		prefix = cygdrivePrefix(filepath.Dir(bin))
	}
	return cygwinPath(p, prefix)
}

const procCygdrive = "/proc/cygdrive"

// cygdrivePrefix: where the rsync in binDir sees the drives, without a final
// slash ("" for MSYS2). The runtime DLL beside rsync tells the family, the
// "cygdrive" line of its etc/fstab wins if the user changed it. No DLL (a
// launcher in another folder): the link, which works with an older rsync.
func cygdrivePrefix(binDir string) string {
	prefix, etc := "", ""
	if _, err := os.Stat(filepath.Join(binDir, "msys-2.0.dll")); err == nil {
		etc = filepath.Join(binDir, "..", "..", "etc", "fstab")
	} else if _, err := os.Stat(filepath.Join(binDir, "cygwin1.dll")); err == nil {
		prefix, etc = "/cygdrive", filepath.Join(binDir, "..", "etc", "fstab")
	} else {
		return procCygdrive
	}
	fstab, _ := os.ReadFile(etc) // missing: the default of the family
	for _, line := range strings.Split(string(fstab), "\n") {
		f := strings.Fields(line)
		if len(f) >= 3 && !strings.HasPrefix(f[0], "#") && f[2] == "cygdrive" && strings.HasPrefix(f[1], "/") {
			prefix = strings.TrimRight(f[1], "/")
		}
	}
	return prefix
}

// cygwinPath: "C:\A\b" → prefix + "/c/A/b", "\\srv\share\x" →
// "//srv/share/x" (the UNC form of Cygwin). Remote specs (host:path,
// rsync://) and paths already in POSIX form pass through untouched. A
// backslash cannot be part of a Windows file name, so turning every one into
// a slash is safe.
func cygwinPath(p, prefix string) string {
	if len(p) >= 2 && p[1] == ':' && isASCIILetter(p[0]) && (len(p) == 2 || p[2] == '\\' || p[2] == '/') {
		rest := strings.ReplaceAll(p[2:], `\`, "/")
		if rest == "" {
			rest = "/"
		}
		return prefix + "/" + strings.ToLower(p[:1]) + rest
	}
	if strings.HasPrefix(p, `\\`) {
		return strings.ReplaceAll(p, `\`, "/")
	}
	return p
}

func isASCIILetter(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

// isWindowsLocalPath: on Windows, a path with a drive letter or a UNC prefix
// (the ones cygwinPath converts). Paths in "/" form and remote specs keep
// the separator-agnostic handling of pathBase and pathJoin.
func isWindowsLocalPath(p string) bool {
	return runtime.GOOS == "windows" && cygwinPath(p, procCygdrive) != p
}
