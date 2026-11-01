// SPDX-License-Identifier: MIT

package lingua

import "testing"

func TestT(t *testing.T) {
	defer Imposta("it")
	for _, c := range []struct{ codice, atteso string }{
		{"it", "ciao"}, {"en", "hello"}, {"es", "hola"}, {"fr", "ciao"}, {"", "ciao"},
	} {
		Imposta(c.codice)
		if got := T("ciao", "hello", "hola"); got != c.atteso {
			t.Errorf("%q: %q, atteso %q", c.codice, got, c.atteso)
		}
	}
}

func TestErrore(t *testing.T) {
	defer Imposta("it")
	var e error = Errore{"occupato", "busy", "ocupado"}
	Imposta("es")
	if e.Error() != "ocupado" || e != (Errore{"occupato", "busy", "ocupado"}) {
		t.Fatal(e)
	}
}
