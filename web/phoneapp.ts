// Where the phone app comes from (docs/RELEASING.md, "Update channels"). One place for the web (GetPhoneApp.tsx shows
// them as QR codes, so nobody copies a link to the phone) and the server (server/track.ts).

/** The iPhone app on the App Store (stable, on the App Store since 2026-12-11). */
export const APP_STORE = 'https://apps.apple.com/app/id6838464799';
/** The iPhone app's public TestFlight beta (the beta channel). */
export const TESTFLIGHT_PUBLIC = 'https://testflight.apple.com/join/5MjGPRa6';
/** How to build the Android app yourself, while it is not on Google Play for everyone. */
export const ANDROID_BUILD = 'https://github.com/taskdeskdev/taskdesk/blob/master/docs/android.md#build-and-try-it';
/** Google Play's open testing: the opt-in page. */
export const PLAY_OPT_IN = 'https://play.google.com/apps/testing/dev.taskdesk.mobile';
/** The Android app's Google Play page. */
export const PLAY_STORE = 'https://play.google.com/store/apps/details?id=dev.taskdesk.mobile';
