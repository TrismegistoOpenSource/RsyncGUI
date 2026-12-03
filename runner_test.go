// SPDX-License-Identifier: MIT

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// M1: l'output di rsync in finestra non passa più da uno Scanner da 1 MB. Un rsync che scrive più di 1 MB
// separato solo da «\r» (la riga di avanzamento riscritta per ore su un file grande) faceva uscire la lettura e
// bloccava rsync per sempre.
func TestM1RigheLunghePiuDiUnMegaNonBloccanoIlRunner(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("il finto rsync è uno script sh")
	}
	dir := t.TempDir()
	script := "#!/bin/sh\ni=0\nwhile [ $i -lt 30000 ]; do printf 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz\\r'; i=$((i+1)); done\nexit 0\n"
	if err := os.WriteFile(filepath.Join(dir, "rsync"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("RSYNCGUI_CONFIG_DIR", t.TempDir())

	a := NewApp()
	done := make(chan struct{})
	var code int
	var err error
	go func() {
		defer close(done)
		code, err = a.execRsync(t.Context(), SyncOptions{}, []string{t.TempDir()}, t.TempDir())
	}()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("il runner è rimasto appeso")
	}
	if err != nil || code != 0 {
		t.Fatalf("code=%d err=%v", code, err)
	}
}
