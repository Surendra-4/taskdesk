// Developer install only (the Chrome Web Store version connects with a connect code instead).
// Copy to config.js (git-ignored). `server` is the desktop app's relay ws://127.0.0.1:<port>/chromebridge/v2 (a server
// on the Taskdesk network) or ws://127.0.0.1:5270/chromebridge (the Taskdesk service on this computer), `token` the
// pairing token.
export const CONFIG = { server: 'ws://127.0.0.1:41000/chromebridge/v2', token: 'PAIRING_TOKEN' }
