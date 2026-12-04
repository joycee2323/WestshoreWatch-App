# Release TODO

## At the next iOS native release: align `app.config.js` to 1.3.0

Android ships 1.3.0 (versionCode 48) from `android/app/build.gradle`, but
`app.config.js` still says `version = '1.2.5'` and `android.versionCode: 43`, and
`android/app/src/main/res/values/strings.xml` still has `expo_runtime_version` 1.2.5.
These were left behind on purpose.

- At the next iOS native (store) build, set `app.config.js` `version` to **1.3.0** (or
  whatever that release is) and match `android.versionCode` and `strings.xml` to gradle.
- **Any edit to `app.config.js` changes the iOS fingerprint** (the whole expo config is
  hashed). The current iOS fingerprint is `3ea5e99fc169b458f4c70559607b1adb06b7ac0b`. A
  new fingerprint means OTA updates stop reaching iOS builds already in the store. So
  make this change only together with a new iOS native build, never on its own and never
  before an OTA.
- Draft PR #40 (release 1.3.1) already changes `app.config.js`. If #40 is the next iOS
  native release, it does this alignment.
