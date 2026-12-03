// SPDX-License-Identifier: MIT

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"rsyncgui/internal/lingua"
)

// Settings are app preferences, kept in their own file.
//
// They are deliberately not stored inside profiles.json: that file holds the
// user's backup configuration, is the one thing in here that would be painful
// to lose, and every extra reason to rewrite it is another chance to damage
// it. Preferences are cheap to lose, so they live apart.
type Settings struct {
	// DetachJobs keeps copies running when the window is closed. Default on:
	// it is what 2.3 is for. Off restores the 2.2 behaviour, where a job
	// belongs to the window that started it.
	DetachJobs bool `json:"detachJobs"`
	// HistoryRetentionHours is how long finished jobs stay in Attività before
	// the startup cleanup removes them. The status dots on the profiles are
	// derived from these jobs, so this is also how long a profile keeps
	// showing its last outcome.
	HistoryRetentionHours int `json:"historyRetentionHours"`
	// Language of the interface: "it", "en" or "es". Empty until the window
	// picks one from the system language at first start.
	Language string `json:"language"`
}

func defaultSettings() Settings { return Settings{DetachJobs: true, HistoryRetentionHours: 8} }

func settingsPath() (string, error) {
	dir, err := configDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "settings.json"), nil
}

// loadSettings never fails loudly: a missing or damaged preferences file is
// not a reason to stop someone from running a backup, so the defaults win.
func loadSettings() Settings {
	path, err := settingsPath()
	if err != nil {
		return defaultSettings()
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return defaultSettings()
	}
	s := defaultSettings()
	if err := json.Unmarshal(data, &s); err != nil {
		return defaultSettings()
	}
	// A file written before the field existed decodes it to zero, which would
	// mean "delete everything at once": fall back to the default instead.
	if s.HistoryRetentionHours <= 0 {
		s.HistoryRetentionHours = defaultSettings().HistoryRetentionHours
	}
	return s
}

func saveSettings(s Settings) error {
	path, err := settingsPath()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, data, 0o644)
}

func (a *App) detachEnabled() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.settings.DetachJobs
}

// SetDetachJobs is bound to the frontend switch.
func (a *App) SetDetachJobs(on bool) error {
	a.mu.Lock()
	a.settings.DetachJobs = on
	s := a.settings
	a.mu.Unlock()
	return saveSettings(s)
}

// runLabel names a run for the Attività list: the profile's own name when
// there is one, otherwise what the profiles have in common.
func runLabel(list []SyncProfile) string {
	switch {
	case len(list) == 0:
		return tr("Copia", "Copy", "Copia")
	case len(list) == 1:
		return list[0].Name
	}
	tag := list[0].Tag
	for _, p := range list {
		if p.Tag != tag {
			tag = ""
			break
		}
	}
	if tag != "" {
		return fmt.Sprintf(tr("Gruppo: %s", "Group: %s", "Grupo: %s"), tag)
	}
	names := make([]string, 0, len(list))
	for _, p := range list {
		names = append(names, p.Name)
	}
	if len(names) > 3 {
		return fmt.Sprintf(tr("%s e altri %d", "%s and %d more", "%s y %d más"), strings.Join(names[:3], ", "), len(names)-3)
	}
	return strings.Join(names, ", ")
}

// tr returns the text in the interface language (internal/lingua).
func tr(it, en, es string) string { return lingua.T(it, en, es) }

// SetLanguage switches the interface language and remembers it.
func (a *App) SetLanguage(code string) error {
	code = lingua.Valida(code)
	lingua.Imposta(code)
	a.mu.Lock()
	a.settings.Language = code
	s := a.settings
	a.mu.Unlock()
	return saveSettings(s)
}

// Messages written both by the in-window runner and by the supervisor.
func msgSorgenteSaltata() string {
	return tr("%s: cartella non disponibile, saltata: %s", "%s: folder not available, skipped: %s", "%s: carpeta no disponible, omitida: %s")
}
func msgSorgenteVuota() string {
	return tr("%s: cartella vuota con l'eliminazione attiva, saltata per non svuotare la destinazione: %s", "%s: empty folder with deletion on, skipped so the destination is not emptied: %s", "%s: carpeta vacía con la eliminación activa, omitida para no vaciar el destino: %s")
}
func msgSaltataConDelete() string {
	return tr("%s: una cartella è stata saltata e l'eliminazione è attiva: il profilo non parte, per non cancellare dalla destinazione ciò che veniva da quella cartella", "%s: a folder was skipped and deletion is on: the profile does not run, so nothing that came from that folder is deleted from the destination", "%s: se omitió una carpeta y la eliminación está activa: el perfil no se ejecuta, para no borrar del destino lo que venía de esa carpeta")
}
func msgNessunaSorgente() string {
	return tr("%s: nessuna cartella disponibile, niente da copiare", "%s: no folder available, nothing to copy", "%s: ninguna carpeta disponible, nada que copiar")
}
func msgDestinazioneSaltata() string {
	return tr("%s: destinazione non disponibile, saltata: %s", "%s: destination not available, skipped: %s", "%s: destino no disponible, omitido: %s")
}
func msgVerso() string      { return tr("→ verso %s\n", "→ to %s\n", "→ hacia %s\n") }
func msgCompletato() string { return tr("Completato.\n", "Done.\n", "Completado.\n") }
func msgParziale() string {
	return tr("%s → %s: completata, ma alcuni file non sono copiati (vedi il registro)", "%s → %s: done, but some files are not copied (see the log)", "%s → %s: completada, pero algunos archivos no se han copiado (mira el registro)")
}
func msgErroreRsync() string {
	return tr("%s → %s: rsync è terminato con un errore (codice %d)%s", "%s → %s: rsync ended with an error (code %d)%s", "%s → %s: rsync terminó con un error (código %d)%s")
}
func msgProtezioni() string {
	return tr("Protezione dei nomi accentati non riuscita: %v", "Protection of accented names failed: %v", "Protección de los nombres con acentos fallida: %v")
}
func errRsyncMancante() error {
	return errors.New(tr("rsync non trovato. Installalo per usare l'app.", "rsync not found. Install it to use the app.", "rsync no encontrado. Instálalo para usar la app."))
}
