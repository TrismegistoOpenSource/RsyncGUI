// SPDX-License-Identifier: MIT

package main

import (
	"context"
	"sync"
	"time"

	"rsyncgui/internal/autoverifica"
	"rsyncgui/internal/lingua"
)

// appVersion must match productVersion in wails.json (TestVersionMatchesWails).
const appVersion = "3.1.0"

// releaseRepo is where the signed release lives; the startup self-check
// downloads its signature from there (see internal/autoverifica).
const releaseRepo = "TrismegistoOpenSource/RsyncGUI"

// integrityState holds the outcome of the startup self-check, in the language
// it was written in.
type integrityState struct {
	mu    sync.Mutex
	lang  string
	state autoverifica.Stato
}

// VerifyIntegrity checks that the program's files are intact and, when the
// release is public, signed by its publisher (internal/autoverifica). The
// frontend calls it after the first paint, so it never delays startup. Later
// calls return the same outcome; after a language change it runs again, to have
// the text in the new language (a verified signature is cached, so no download).
// The last outcome is also written to the config folder (autoverifica-stato.json).
func (a *App) VerifyIntegrity() autoverifica.Stato {
	a.integrity.mu.Lock()
	defer a.integrity.mu.Unlock()
	if lang := lingua.Corrente(); a.integrity.lang != lang {
		a.integrity.lang = lang
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		defer cancel()
		dir, _ := configDir()
		write := func(s autoverifica.Stato) {
			if dir != "" {
				_ = autoverifica.ScriviStato(dir, s)
			}
		}
		a.integrity.state = autoverifica.Verifica(ctx, autoverifica.Configurazione{
			Versione:     appVersion,
			Repo:         releaseRepo,
			CartellaDati: dir,
			Avanzamento:  write, // the local result is on disk at once, before the network check
		})
		write(a.integrity.state)
	}
	return a.integrity.state
}
