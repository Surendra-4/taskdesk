// The options of the main window, apart from main.cjs so a test can check them (main.cjs needs Electron to load).

/**
 * `acceptFirstMouse`: on macOS a click on the window while another app (a browser next to it) is active only activated the
 * window and never reached the page, so a one-shot button such as a card's "Remind me" quick pick seemed to do nothing.
 * With it macOS gives the page the click but leaves the other app active; `activate-preload.cjs` brings Taskdesk
 * forward on that click.
 *
 * Windows and Linux keep the system's own title bar (with its minimize, maximize and close buttons): `hiddenInset` and
 * the traffic lights exist only on macOS, and without a frame there would be no buttons at all. The menu bar hides
 * until Alt is pressed, like most Windows apps without a menu of their own in sight. The page leaves no room for
 * macOS' buttons there (`--mac-buttons` is 0 outside the Mac app, web/styles.css).
 */
function mainWindowOptions(bounds, preload, platform = process.platform, icon = defaultIcon(platform), dark = false) {
  const mac = platform === 'darwin';
  return {
    ...bounds,
    minWidth: 560,
    minHeight: 400,
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : { autoHideMenuBar: true, ...(icon ? { icon } : {}) }),
    backgroundColor: windowBackground(dark),
    show: false,
    acceptFirstMouse: true,
    webPreferences: { contextIsolation: true, sandbox: true, webviewTag: true, preload },
  };
}

/**
 * Shows the main window on the whole screen. macOS draws the window under its hidden title bar, so the work area
 * bounds fill it. Windows and Linux keep the system title bar and borders: setting the bounds to the work area
 * leaves that chrome inside the bounds and the window not maximized, so maximize it instead.
 */
function showMainWindow(win, bounds, platform = process.platform) {
  if (platform === 'darwin') win.setBounds(bounds);
  else win.maximize();
  win.show();
}

/** The window's color before its page draws: the `bg` token of design/tokens.json, light or dark as the system. */
function windowBackground(dark) {
  return dark ? '#09090b' : '#ffffff';
}

/** The window and taskbar icon outside the Mac (the Mac app has it in its bundle): assets/ next to electron/. */
function defaultIcon(platform) {
  if (platform === 'darwin') return null;
  return require('node:path').join(__dirname, '..', 'assets', platform === 'win32' ? 'Taskdesk.ico' : 'Taskdesk.png');
}

module.exports = { mainWindowOptions, showMainWindow, windowBackground };
