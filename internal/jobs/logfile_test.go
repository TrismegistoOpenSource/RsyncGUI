// SPDX-License-Identifier: MIT

package jobs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A3: se la compattazione fallisce (disco pieno, antivirus) il registro resta aperto,
// Write non dà errore (altrimenti rsync muore per SIGPIPE) e non va in panico.
func TestA3CompattazioneFallitaNonFermaLaCopia(t *testing.T) {
	path := filepath.Join(t.TempDir(), "job.log")
	w, err := NewLogWriter(path)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	// il file temporaneo della compattazione non si può creare: al suo posto c'è una cartella
	if err := os.Mkdir(path+".tmp", 0o700); err != nil {
		t.Fatal(err)
	}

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
