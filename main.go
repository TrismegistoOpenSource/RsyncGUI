// SPDX-License-Identifier: MIT

package main

import (
	"embed"
	"io/fs"
	"runtime"
	"strings"

	"rsyncgui/internal/licenze"
	"rsyncgui/internal/lingua"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/menu"
	"github.com/wailsapp/wails/v2/pkg/menu/keys"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed all:frontend/ui
var assets embed.FS

// I testi delle licenze (raccolti a ogni build in internal/licenze/testi/raccolta) viaggiano dentro l'eseguibile.
//
//go:embed all:internal/licenze/testi
var testiLicenze embed.FS

// usaLicenzeIncorporate passa al pacchetto licenze i testi incorporati (percorso → testo).
func usaLicenzeIncorporate() {
	m := map[string]string{}
	_ = fs.WalkDir(testiLicenze, "internal/licenze", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if b, e := testiLicenze.ReadFile(p); e == nil {
				m[strings.TrimPrefix(p, "internal/licenze/")] = string(b)
			}
		}
		return nil
	})
	licenze.Usa(m)
}

// menuMac: su macOS la voce «Informazioni su RsyncGUI» del menu dell'app apre la finestra delle licenze dentro il programma (il riquadro di
// sistema non può elencarle). Su Windows e Linux non c'è menu: la finestra si apre con il clic sul numero di versione.
// shortcut: il testo del menu si legge all'avvio, una lingua cambiata dopo si vede al riavvio.
func menuMac(app *App) *menu.Menu {
	if runtime.GOOS != "darwin" {
		return nil
	}
	m := menu.NewMenu()
	m.Append(menu.SubMenu("RsyncGUI", menu.NewMenuFromItems(
		menu.Text(tr("Informazioni su RsyncGUI e licenze…", "About RsyncGUI and licenses…", "Acerca de RsyncGUI y licencias…"), nil, func(_ *menu.CallbackData) {
			if app.ctx != nil {
				wr.EventsEmit(app.ctx, "apri-licenze")
			}
		}),
		menu.Separator(),
		menu.Text(tr("Nascondi RsyncGUI", "Hide RsyncGUI", "Ocultar RsyncGUI"), keys.CmdOrCtrl("h"), func(_ *menu.CallbackData) { wr.Hide(app.ctx) }),
		menu.Separator(),
		menu.Text(tr("Esci da RsyncGUI", "Quit RsyncGUI", "Salir de RsyncGUI"), keys.CmdOrCtrl("q"), func(_ *menu.CallbackData) { wr.Quit(app.ctx) }),
	)))
	m.Append(menu.EditMenu()) // copia e incolla nei campi di testo
	m.Append(menu.WindowMenu())
	return m
}

func main() {
	// Started with --supervise, this process is a detached job runner, not a
	// window: it must never reach wails.Run.
	if runAskpassIfRequested() {
		return
	}
	if runSupervisorIfRequested() {
		return
	}

	lingua.Imposta(loadSettings().Language)
	usaLicenzeIncorporate()
	app := NewApp()

	err := wails.Run(&options.App{
		Title:     "RsyncGUI",
		Width:     960,
		Height:    640,
		MinWidth:  780,
		MinHeight: 540,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 14, G: 16, B: 22, A: 255},
		OnStartup:        app.startup,
		Linux: &linux.Options{
			Icon: windowIcon(appIcon), // ridotta: vedi icon_linux.go
		},
		Bind: []interface{}{
			app,
		},
		Menu: menuMac(app),
		Mac: &mac.Options{
			TitleBar: mac.TitleBarHiddenInset(),
			About: &mac.AboutInfo{
				Title:   "RsyncGUI " + appVersion,
				Message: tr("Interfaccia per rsync", "Interface for rsync", "Interfaz para rsync"),
			},
		},
	})
	if err != nil {
		panic(err)
	}
}
