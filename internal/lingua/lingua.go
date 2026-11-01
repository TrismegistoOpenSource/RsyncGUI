// SPDX-License-Identifier: MIT

// Package lingua holds the interface language: Italian, English or Spanish.
// Every message is written as T(italiano, english, español) where it is used,
// so the three versions stay side by side and none can go missing.
package lingua

import "sync/atomic"

var corrente atomic.Value // "it", "en" or "es"

// Valida turns anything that is not "en" or "es" into "it".
func Valida(codice string) string {
	if codice == "en" || codice == "es" {
		return codice
	}
	return "it"
}

// Imposta sets the language for the whole process.
func Imposta(codice string) { corrente.Store(Valida(codice)) }

// Corrente returns the language in use; Italian until Imposta is called.
func Corrente() string {
	if c, ok := corrente.Load().(string); ok {
		return c
	}
	return "it"
}

// T returns the text in the current language.
func T(it, en, es string) string {
	switch Corrente() {
	case "en":
		return en
	case "es":
		return es
	}
	return it
}

// Errore is a fixed error (a sentinel for errors.Is) whose text follows the
// current language: [italiano, english, español].
type Errore [3]string

func (e Errore) Error() string { return T(e[0], e[1], e[2]) }
