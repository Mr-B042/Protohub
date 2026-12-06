# protohub-call-recorder

Android-only Capacitor plugin that records phone calls for the Protohub app.

- **Why an accessibility service:** from Android 10, an ordinary app that uses the
  microphone during a phone call only gets silence. An accessibility service is the
  exception an installable app can use (the same route Cube ACR takes).
- **How a call is noticed:** the phone's call-state listener, plus a backup check of
  the audio mode every 2 seconds (the listener was seen going quiet after app updates).
- **Where recordings go:** the app's own folder on the phone (`recordings/`). Nothing
  is uploaded yet (that is Part 2/3 of the call recording plan).
- **iPhone:** Apple lets no app record phone calls, so there is no iOS side.

It lives here (tracked in git) rather than in `android/` because `android/` is
regenerated and git-ignored. `npx cap sync android` picks it up from `node_modules`
through the `file:native/call-recorder` dependency in the root package.json.

The web side: `src/lib/call-recorder.ts`, page: "Call Recording".
