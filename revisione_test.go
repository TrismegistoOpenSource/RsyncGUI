// SPDX-License-Identifier: MIT

package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// Prove delle correzioni della revisione del 10/11/2026 (3.2.0). Tutte su cartelle
// temporanee: mai il profiles.json vero dell'utente.

func appConProfili(t *testing.T, contenuto string) (*App, string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("RSYNCGUI_CONFIG_DIR", dir)
	path := filepath.Join(dir, "profiles.json")
	if contenuto != "" {
		if err := os.WriteFile(path, []byte(contenuto), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	a := NewApp()
	a.load()
	return a, path
}

func copieCorrotte(t *testing.T, path string) []string {
	t.Helper()
	m, err := filepath.Glob(path + ".corrotto-*")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// A2: un profiles.json che non è JSON non diventa «nessun profilo»: se ne tiene una copia,
// il file resta com'è e i salvataggi si fermano finché l'utente non conferma.
func TestA2FileIllegibileSiTieneEBloccaIlSalvataggio(t *testing.T) {
	rotto := `[{"id":"A","name":"uno","sources":["/a"],"destinations":["/b"]},`
	a, path := appConProfili(t, rotto)

	if a.GetState().ProfilesProblem == "" {
		t.Fatal("il file rotto va segnalato")
	}
	copie := copieCorrotte(t, path)
	if len(copie) != 1 {
		t.Fatalf("serve una copia .corrotto-…: %v", copie)
	}
	if b, _ := os.ReadFile(copie[0]); string(b) != rotto {
		t.Fatalf("la copia deve essere identica: %q", b)
	}
	if b, _ := os.ReadFile(path); string(b) != rotto {
		t.Fatalf("il file originale non va toccato: %q", b)
	}

	nuovo := SyncProfile{Name: "x", Sources: []string{"/s"}, Destinations: []string{"/d"}}
	if _, err := a.SaveProfile(nuovo); err == nil {
		t.Fatal("SaveProfile deve rifiutare finché l'utente non conferma")
	}
	if len(a.profiles) != 0 {
		t.Fatalf("un salvataggio rifiutato non deve cambiare la lista: %+v", a.profiles)
	}
	if _, err := a.DeleteProfiles([]string{"A"}); err == nil {
		t.Fatal("DeleteProfiles deve rifiutare")
	}
	if _, err := a.ReorderProfiles(nil); err == nil {
		t.Fatal("ReorderProfiles deve rifiutare")
	}
	if _, err := a.mergeProfiles(nil); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(path); string(b) != rotto {
		t.Fatalf("nessun salvataggio rifiutato ha toccato il file: %q", b)
	}

	a.AcceptProfilesProblem()
	if a.GetState().ProfilesProblem != "" {
		t.Fatal("dopo la conferma l'avviso sparisce")
	}
	if _, err := a.SaveProfile(nuovo); err != nil {
		t.Fatalf("dopo la conferma si salva: %v", err)
	}
	if b, _ := os.ReadFile(copie[0]); string(b) != rotto {
		t.Fatal("la copia .corrotto deve restare com'era")
	}
}

// A2: il file rotto non finisce mai sopra il .bak, che può essere l'ultima copia buona.
func TestA2IlBakBuonoNonSiSovrascriveConUnFileRotto(t *testing.T) {
	a, path := appConProfili(t, `{non json`)
	buono := `[{"id":"Z","name":"vecchio","sources":["/a"],"destinations":["/b"]}]`
	bak := path + ".bak"
	if err := os.WriteFile(bak, []byte(buono), 0o600); err != nil {
		t.Fatal(err)
	}
	a.AcceptProfilesProblem()
	for i := 0; i < 2; i++ { // anche il secondo salvataggio
		if _, err := a.SaveProfile(SyncProfile{Name: "n", Sources: []string{"/s"}, Destinations: []string{"/d"}}); err != nil {
			t.Fatal(err)
		}
	}
	// Il primo salvataggio vede il file rotto e lascia il .bak buono; il secondo vede un file valido
	// (quello del primo) e lo copia: il .bak è allora il primo salvataggio, mai il testo rotto.
	b, _ := os.ReadFile(bak)
	if strings.Contains(string(b), "non json") {
		t.Fatalf("il .bak contiene il file rotto: %q", b)
	}
}

func TestA2ECopieDelloStessoGiornoNonSiSovrascrivono(t *testing.T) {
	a, path := appConProfili(t, `{prima`)
	_ = a
	if err := os.WriteFile(path, []byte(`{seconda`), 0o600); err != nil {
		t.Fatal(err)
	}
	b := NewApp()
	b.load()
	copie := copieCorrotte(t, path)
	if len(copie) != 2 {
		t.Fatalf("due avvii, due copie diverse: %v", copie)
	}
}

func TestA2BomEFileVuotoNonSonoDanni(t *testing.T) {
	a, path := appConProfili(t, "\xef\xbb\xbf"+`[{"id":"A","name":"uno","sources":["/a"],"destinations":["/b"]}]`)
	if a.GetState().ProfilesProblem != "" || len(a.profiles) != 1 {
		t.Fatalf("un BOM da modifica a mano non è un danno: %+v", a.GetState())
	}
	if len(copieCorrotte(t, path)) != 0 {
		t.Fatal("nessuna copia per un file valido")
	}
	v, _ := appConProfili(t, "  \n")
	if v.GetState().ProfilesProblem != "" {
		t.Fatal("un file vuoto non è un danno")
	}
}

// M5: l'importazione non sostituisce mai un profilo nostro.
func TestM5ImportazioneNonSostituisceMaiEIdDoppiSonoRifiutati(t *testing.T) {
	t.Setenv("RSYNCGUI_CONFIG_DIR", t.TempDir())
	a := NewApp()
	mio := SyncProfile{ID: "A", Name: "uno", Sources: []string{"/a"}, Destinations: []string{"/b"}}
	a.profiles = []SyncProfile{mio}

	// stesso ID e stesso contenuto: già presente, niente doppioni
	res, err := a.mergeProfiles([]SyncProfile{mio})
	if err != nil || res.Identical != 1 || res.Added != 0 || len(a.profiles) != 1 {
		t.Fatalf("identico: %+v, %v, %d profili", res, err, len(a.profiles))
	}

	// stesso ID, opzioni pericolose: entra come copia, il nostro resta com'è
	ostile := mio
	ostile.Options.Delete = true
	ostile.Destinations = []string{"/altrove"}
	res, err = a.mergeProfiles([]SyncProfile{ostile})
	if err != nil || res.AsCopy != 1 {
		t.Fatalf("copia: %+v, %v", res, err)
	}
	if a.profiles[0].Options.Delete || a.profiles[0].Destinations[0] != "/b" {
		t.Fatalf("il profilo nostro è cambiato: %+v", a.profiles[0])
	}

	// ID doppi nello stesso file: il file è rifiutato per intero
	n := len(a.profiles)
	_, err = a.mergeProfiles([]SyncProfile{
		{ID: "Q", Name: "q1", Sources: []string{"/q"}, Destinations: []string{"/r"}},
		{ID: "Q", Name: "q2", Sources: []string{"/q2"}, Destinations: []string{"/r2"}},
	})
	if err == nil || len(a.profiles) != n {
		t.Fatalf("ID doppi: err=%v, profili %d→%d", err, n, len(a.profiles))
	}
}

// M6: il ripristino non eredita «Prova» né le esclusioni del profilo.
func TestM6RipristinoSpegneLaProvaEToglieLeEsclusioni(t *testing.T) {
	p := SyncProfile{ID: "A", Name: "uno", Sources: []string{"/orig"}, Destinations: []string{"/backup"}}
	p.Options.DryRun = true
	p.Options.Delete = true
	p.Options.CustomExcludes = []string{"*.psd"}
	plan := restorePlan(p)
	r := restoreProfile(p, plan, false)
	if r.Options.DryRun {
		t.Error("un ripristino in prova non copierebbe niente ma direbbe «Completata»")
	}
	if len(r.Options.CustomExcludes) != 0 {
		t.Errorf("le esclusioni del profilo lascerebbero fuori file che il backup ha: %v", r.Options.CustomExcludes)
	}
	if r.Options.Delete {
		t.Error("Delete segue solo la scelta dell'utente nel ripristino")
	}
	if len(p.Options.CustomExcludes) != 1 || !p.Options.DryRun {
		t.Error("il profilo originale non si deve toccare")
	}
}

// A1: una sorgente locale vuota con --delete si salta, la destinazione resta com'è.
func TestA1SorgenteVuotaConDeleteSiSalta(t *testing.T) {
	t.Setenv("RSYNCGUI_CONFIG_DIR", t.TempDir())
	vuota, dest := t.TempDir(), t.TempDir()
	prezioso := filepath.Join(dest, "prezioso.txt")
	if err := os.WriteFile(prezioso, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !sourceEmptyWithDelete(vuota, true) || sourceEmptyWithDelete(vuota, false) {
		t.Fatal("vuota+delete sì, vuota senza delete no")
	}
	if sourceEmptyWithDelete(dest, true) {
		t.Fatal("una cartella con dentro dei file non è vuota")
	}
	if sourceEmptyWithDelete("nas:/dati", true) {
		t.Fatal("un percorso remoto non si ispeziona")
	}

	a := NewApp()
	p := SyncProfile{Name: "disco", Sources: []string{vuota}, Destinations: []string{dest}}
	p.Options.Delete = true
	completed, issues := a.runProfile(context.Background(), p)
	if completed != 0 || len(issues) < 1 {
		t.Fatalf("completed=%d issues=%v", completed, issues)
	}
	if _, err := os.Stat(prezioso); err != nil {
		t.Fatalf("la destinazione non doveva essere toccata: %v", err)
	}
	if !strings.Contains(strings.Join(issues, " "), vuota) {
		t.Fatalf("il motivo deve nominare la cartella: %v", issues)
	}
}

// Permessi: la cartella di configurazione non è leggibile dagli altri utenti.
func TestConfigDirNonEPubblica(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("i permessi Unix non valgono su Windows")
	}
	base := t.TempDir()
	t.Setenv("RSYNCGUI_CONFIG_DIR", filepath.Join(base, "nuova"))
	dir, err := configDir()
	if err != nil {
		t.Fatal(err)
	}
	fi, _ := os.Stat(dir)
	if fi.Mode().Perm() != 0o700 {
		t.Errorf("cartella: %v", fi.Mode().Perm())
	}
	a := NewApp()
	if _, err := a.SaveProfile(SyncProfile{Name: "n", Sources: []string{"/s"}, Destinations: []string{"/d"}}); err != nil {
		t.Fatal(err)
	}
	pf, _ := os.Stat(filepath.Join(dir, "profiles.json"))
	if pf.Mode().Perm() != 0o600 {
		t.Errorf("profiles.json: %v", pf.Mode().Perm())
	}
}

func TestKeepUnreadableProfilesUsaLaData(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "profiles.json")
	msg := keepUnreadableProfiles(path, []byte("x"), time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC))
	if _, err := os.Stat(path + ".corrotto-20261203"); err != nil || !strings.Contains(msg, "corrotto-20261203") {
		t.Fatalf("copia con la data nel nome: %v / %s", err, msg)
	}
}

// M8: un pezzo di registro non finisce a metà di una lettera accentata: la lettera resta per il pezzo dopo.
func TestM8IlRegistroNonSiTagliaDentroUnaLettera(t *testing.T) {
	a, id := writeJobWithLog(t, 10)
	store, err := jobStore()
	if err != nil {
		t.Fatal(err)
	}
	p, _ := store.Paths(id)
	// il confine del pezzo cade in mezzo alla «è» (2 byte)
	contenuto := strings.Repeat("a", logChunkBytes-1) + "è" + "fine\n"
	if err := os.WriteFile(p.Log, []byte(contenuto), 0o600); err != nil {
		t.Fatal(err)
	}
	// parte dall'inizio: il file è più piccolo della finestra iniziale
	first, err := a.ReadJobLog(id, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !utf8.ValidString(first.Text) {
		t.Fatal("il primo pezzo finisce a metà di una lettera")
	}
	second, err := a.ReadJobLog(id, first.Offset)
	if err != nil {
		t.Fatal(err)
	}
	if !utf8.ValidString(second.Text) || !strings.HasPrefix(second.Text, "è") {
		t.Fatalf("il secondo pezzo deve cominciare dalla lettera intera: %q", second.Text)
	}
	if first.Text+second.Text != contenuto {
		t.Fatal("i due pezzi insieme devono dare il registro intero")
	}
}

// Revisione di sicurezza (03/12/2026), punto 1: un file che c'è ma non si legge non è «nessun profilo».
func TestA2FileNonLeggibileBloccaIlSalvataggio(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("servono permessi Unix e un utente normale")
	}
	dir := t.TempDir()
	t.Setenv("RSYNCGUI_CONFIG_DIR", dir)
	path := filepath.Join(dir, "profiles.json")
	if err := os.WriteFile(path, []byte(`[]`), 0o000); err != nil {
		t.Fatal(err)
	}
	a := NewApp()
	a.load()
	if a.GetState().ProfilesProblem == "" {
		t.Fatal("un file illeggibile va segnalato")
	}
	if _, err := a.SaveProfile(SyncProfile{Name: "n", Sources: []string{"/s"}, Destinations: []string{"/d"}}); err == nil {
		t.Fatal("non si salva sopra un file che non si legge")
	}
}

// punto 3: il .bak buono si mette da parte, e un JSON valido ma di forma sbagliata non lo sostituisce.
func TestA2IlBakBuonoSiMetteDaParteEIlJSONStranoNonLoSostituisce(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("RSYNCGUI_CONFIG_DIR", dir)
	path := filepath.Join(dir, "profiles.json")
	buono := `[{"id":"Z","name":"vecchio","sources":["/a"],"destinations":["/b"]}]`
	if err := os.WriteFile(path, []byte(`{"non":"una lista"}`), 0o600); err != nil { // JSON valido, forma sbagliata
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".bak", []byte(buono), 0o600); err != nil {
		t.Fatal(err)
	}
	a := NewApp()
	a.load()
	if a.GetState().ProfilesProblem == "" {
		t.Fatal("un JSON che non è un elenco di profili è un danno")
	}
	salvato, _ := filepath.Glob(path + ".bak.salvato-*")
	if len(salvato) != 1 {
		t.Fatalf("il .bak buono va messo da parte: %v", salvato)
	}
	if b, _ := os.ReadFile(salvato[0]); string(b) != buono {
		t.Fatal("la copia del .bak deve essere identica")
	}
	a.AcceptProfilesProblem()
	for i := 0; i < 2; i++ {
		if _, err := a.SaveProfile(SyncProfile{Name: "n", Sources: []string{"/s"}, Destinations: []string{"/d"}}); err != nil {
			t.Fatal(err)
		}
	}
	if b, _ := os.ReadFile(salvato[0]); string(b) != buono {
		t.Fatal("la copia messa da parte non si tocca")
	}
	if readsAsProfiles([]byte(`{}`)) || !readsAsProfiles([]byte(`[]`)) {
		t.Fatal("readsAsProfiles: {} no, [] sì")
	}
}

// punto 5: l'esportazione non parte mentre i salvataggi sono bloccati.
func TestA2EsportazioneBloccataConIlFileRotto(t *testing.T) {
	a, _ := appConProfili(t, `{rotto`)
	if _, err := a.ExportProfiles(); err == nil {
		t.Fatal("l'esportazione deve rifiutare finché l'avviso non è confermato")
	}
}

// punto 2: con --delete e le sorgenti fuse nella stessa destinazione, saltarne una cancellerebbe la sua parte.
func TestA1UnaSorgenteSaltataConDeleteFermaIlProfilo(t *testing.T) {
	if !skippedWithSharedDelete(SyncOptions{Delete: true}, 2, 1) {
		t.Fatal("delete + una sorgente saltata + destinazione condivisa: si ferma")
	}
	if skippedWithSharedDelete(SyncOptions{Delete: true, RecreateStructure: true}, 2, 1) ||
		skippedWithSharedDelete(SyncOptions{}, 2, 1) || skippedWithSharedDelete(SyncOptions{Delete: true}, 2, 2) {
		t.Fatal("negli altri casi si procede")
	}
	t.Setenv("RSYNCGUI_CONFIG_DIR", t.TempDir())
	buona, dest := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(buona, "a.txt"), []byte("a"), 0o600); err != nil {
		t.Fatal(err)
	}
	venuto := filepath.Join(dest, "venuto-da-B.txt")
	if err := os.WriteFile(venuto, []byte("b"), 0o600); err != nil {
		t.Fatal(err)
	}
	p := SyncProfile{Name: "due", Sources: []string{buona, filepath.Join(t.TempDir(), "non-esiste")}, Destinations: []string{dest}}
	p.Options.Delete = true
	a := NewApp()
	completed, issues := a.runProfile(context.Background(), p)
	if completed != 0 || len(issues) < 2 {
		t.Fatalf("completed=%d issues=%v", completed, issues)
	}
	if _, err := os.Stat(venuto); err != nil {
		t.Fatalf("la destinazione non doveva essere toccata: %v", err)
	}
}

// ErrWaitDelay con uscita 0: la copia è riuscita anche se un figlio tiene aperta la pipe.
func TestWaitOutcomeUscita0ConPipeAperta(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("script sh")
	}
	cmd := exec.Command("sh", "-c", "(sleep 3) & exit 0")
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.WaitDelay = 200 * time.Millisecond
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	err := cmd.Wait()
	if !errors.Is(err, exec.ErrWaitDelay) {
		t.Skipf("questo sistema non dà ErrWaitDelay (%v)", err)
	}
	if waitOutcome(cmd, err) != nil {
		t.Fatal("uscita 0 = copia riuscita")
	}
}
