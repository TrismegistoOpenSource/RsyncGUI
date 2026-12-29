// SPDX-License-Identifier: MIT

package jobs

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// A3: se la compattazione fallisce (disco pieno, antivirus) il registro resta aperto,
// Write non dà errore (altrimenti rsync muore per SIGPIPE) e non va in panico.
func TestA3CompattazioneFallitaNonFermaLaCopia(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("su Windows la sola lettura di una cartella non impedisce di crearci file")
	}
	path := filepath.Join(t.TempDir(), "job.log")
	w, err := NewLogWriter(path)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	// il file temporaneo della compattazione non si può creare: la cartella è in sola lettura
	if err := os.Chmod(filepath.Dir(path), 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Dir(path), 0o700) })

	grande := []byte(strings.Repeat("riga di prova\n", (logHeadBytes+logTailBytes+logSlackBytes)/14+10))
	if n, err := w.Write(grande); err != nil || n != len(grande) {
		t.Fatalf("Write con compattazione fallita: n=%d err=%v", n, err)
	}
	if w.file == nil {
		t.Fatal("il registro deve restare aperto in aggiunta")
	}
	if n, err := w.Write([]byte("dopo\n")); err != nil || n != 5 {
		t.Fatalf("Write dopo il fallimento: n=%d err=%v", n, err)
	}
	b, _ := os.ReadFile(path)
	if len(b) != len(grande)+5 {
		t.Fatalf("la compattazione doveva fallire e lasciare tutto il registro: %d byte", len(b))
	}
	if !strings.HasSuffix(string(b), "dopo\n") {
		t.Fatal("le righe dopo il fallimento devono arrivare nel registro")
	}
}

func TestA3ScrivereDopoChiudereNonVaInPanico(t *testing.T) {
	w, err := NewLogWriter(filepath.Join(t.TempDir(), "job.log"))
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if n, err := w.Write([]byte("tardi\n")); err != nil || n != 6 {
		t.Fatalf("n=%d err=%v", n, err)
	}
	if !w.Truncated() {
		t.Fatal("il buco va segnalato")
	}
}
