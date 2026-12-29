// SPDX-License-Identifier: MIT

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestCygwinPath(t *testing.T) {
	for in, want := range map[string]string{
		`C:\Users\Nicolò\Dati con spazi`: "/proc/cygdrive/c/Users/Nicolò/Dati con spazi",
		`d:\backup\`:                     "/proc/cygdrive/d/backup/",
		`E:/misto\percorso`:              "/proc/cygdrive/e/misto/percorso",
		`F:\`:                            "/proc/cygdrive/f/",
		`G:`:                             "/proc/cygdrive/g/",
		`\\nas\condivisa\cartella`:       "//nas/condivisa/cartella",
		"utente@host:/srv/dati":          "utente@host:/srv/dati",
		"host:dati":                      "host:dati",
		"rsync://host/modulo":            "rsync://host/modulo",
		"/già/posix":                     "/già/posix",
		"relativo/a":                     "relativo/a",
	} {
		if got := cygwinPath(in, procCygdrive); got != want {
			t.Errorf("cygwinPath(%q) = %q, atteso %q", in, got, want)
		}
	}
}

// Sources, destination and the filter file must all reach rsync converted:
// one plain "C:\..." left behind and rsync takes it for a host.
func TestRsyncArgsConvertsWindowsPaths(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("solo Windows")
	}
	args := rsyncArgs(SyncOptions{Delete: true}, []string{`C:\non esiste\A`}, `D:\Dest`, `C:\Temp\r.rules`)
	n := len(args)
	if args[n-2] != rsyncPath(`C:\non esiste\A`) || args[n-1] != rsyncPath(`D:\Dest`) || args[n-1][0] != '/' {
		t.Errorf("sorgente/destinazione non convertite: %q", args[n-2:])
	}
	found := false
	for _, a := range args {
		if a == "--filter=merge "+rsyncPath(`C:\Temp\r.rules`) {
			found = true
		}
	}
	if !found {
		t.Errorf("file di regole non convertito: %q", args)
	}
}

// The prefix comes from the rsync in use: a destination through the
// /proc/cygdrive link is refused by a recent rsync.
func TestCygdrivePrefix(t *testing.T) {
	for _, c := range []struct{ bin, dll, fstab, want string }{
		{"usr/bin", "msys-2.0.dll", "", ""},
		{"usr/bin", "msys-2.0.dll", "# none /x cygdrive\r\nnone / cygdrive binary,noacl 0 0\r\n", ""},
		{"usr/bin", "msys-2.0.dll", "none /mnt cygdrive binary 0 0\n", "/mnt"},
		{"bin", "cygwin1.dll", "", "/cygdrive"},
		{"bin", "cygwin1.dll", "none / cygdrive binary 0 0\n", ""},
		{"shims", "", "", procCygdrive},
	} {
		root := t.TempDir()
		bin := filepath.Join(root, filepath.FromSlash(c.bin))
		if err := os.MkdirAll(bin, 0o755); err != nil {
			t.Fatal(err)
		}
		if c.dll != "" {
			if err := os.WriteFile(filepath.Join(bin, c.dll), nil, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if c.fstab != "" {
			if err := os.Mkdir(filepath.Join(root, "etc"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(root, "etc", "fstab"), []byte(c.fstab), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if got := cygdrivePrefix(bin); got != c.want {
			t.Errorf("%+v: prefisso %q", c, got)
		}
	}
}
