# Mobile viewport

`set_viewport` uses Chrome DevTools Protocol device emulation on a session-owned tab. Like DevTools' device toolbar, it sets mobile layout, CSS viewport dimensions, device pixel ratio and touch capability without resizing your whole Chrome window.

```text
set_viewport({profileID, tabID, mode: "mobile"})
set_viewport({profileID, tabID, mode: "mobile", width: 430, height: 932, deviceScaleFactor: 3, touch: true})
set_viewport({profileID, tabID, mode: "mobile", width: 844, height: 390, deviceScaleFactor: 2})
set_viewport({profileID, tabID, mode: "desktop"})
```

Mobile defaults are 390×844 CSS pixels, density 3 and touch enabled. Width/height accept 240–2560; density accepts 1–4. Landscape dimensions also set landscape screen orientation. Desktop mode clears metrics and touch overrides; it ignores mobile dimensions.

Take a new `read_page` after switching: prior element refs, frame observations and focus tokens no longer describe the layout. Websites without a mobile viewport meta tag may retain a wide layout viewport, just as on a real mobile browser. The tool does not change the user agent, emulate Safari/iOS, throttle the network or simulate device hardware.

Emulation retains a debugger lease and may show Chrome's debugging banner. It survives ordinary navigation while attached. Desktop reset releases only that lease, preserving other inspection/recording leases. Chrome Cancel, tab closure, disable/disconnect, protected-page navigation or extension updates clear the debugger and reset emulation. It is not restored automatically afterward. If setup partially fails, the tool attempts to clear both overrides and reports the error rather than retrying.
