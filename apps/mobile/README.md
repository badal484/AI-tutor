# Learner phone app (React Native CLI)

The Android and iOS app for learners, built with the **React Native CLI** (not Expo). It has the
same screens as the web app and talks to the same API:

- sign-in with Google only (Supabase Auth; the session is kept on the phone)
- the age check, the AI notice and consents, then onboarding
- home, practice, the live lesson with the tutor (LiveKit on native WebRTC), reports, history,
  progress, what the tutor remembers, and the account screen (consents, data export, deletion)

The API client, response types, interface strings and lesson helpers come from
`packages/core`, shared with the web app.

## Why it has its own node_modules

React Native pins its own React version, which can differ from the web app's. So this folder is
not one of the repo's npm workspaces: it has its own `package-lock.json`, and Metro resolves every
library from `apps/mobile/node_modules`. `@ai-tutor/core` is linked in with a `file:` dependency,
and Metro watches `packages/core` so changes there reload the app.

## Run it

Needs Node 22, plus Android Studio (Android SDK and an emulator) for Android, or Xcode and
CocoaPods on a Mac for iOS. See the React Native "Set up your environment" guide.

```bash
cd apps/mobile
npm install
cp .env.example .env          # optional: API_URL, SUPABASE_URL, SUPABASE_ANON_KEY
set -a; source .env; set +a   # the values are read from the shell when Metro bundles
npm run start:fresh           # Metro; keep it running

npm run android               # in a second terminal, with an emulator or phone connected
# or, on a Mac:
cd ios && bundle install && bundle exec pod install && cd ..
npm run ios
```

With `API_URL` empty, the app uses the API on your computer: `http://10.0.2.2:8080` on the
Android emulator and `http://localhost:8080` on the iOS simulator. A real phone needs your
computer's LAN address, for example `API_URL=http://192.168.1.20:8080`. After changing a setting,
restart Metro with `npm run start:fresh`, because Metro caches the bundled values.

## Settings to make in other places

- **Supabase Auth**: add `aitutor://auth-callback` to the project's redirect URLs, so Google
  sign-in can return to the app.
- **App ids**: the Android `applicationId` and the iOS bundle id are both `com.aitutor` for now.
  Change them to your own reverse-domain id (for example `com.yourcompany.tutor`) before the first
  store upload, because a store listing can't change its id later. Android: `namespace` and
  `applicationId` in `android/app/build.gradle` and the Kotlin package folder. iOS: the target's
  bundle identifier in Xcode.
- **Signing**: a release build needs your own Android upload key (`android/app/build.gradle`,
  `signingConfigs`) and an Apple team selected in Xcode. Neither is in the repo.
- **Store products**: create the subscriptions in App Store Connect and in Play Console (one
  subscription group on iOS, one subscription with monthly and yearly base plans on Android). Put
  their ids in the API's `APPLE_PRODUCTS` and `GOOGLE_PLAY_PRODUCTS` settings, for example
  `plus_month_in=com.aitutor.plus.month.in,plus_year_in=com.aitutor.plus.year.in`. A plan without a
  store id shows "This plan isn't on sale in the app yet" on that phone. On iOS, add the In-App
  Purchase capability in Xcode. Purchases need a real store account: a sandbox tester on iOS, or a
  licence tester and a build uploaded to an internal testing track on Android.
- **Phone notifications** (the daily practice reminder and the trial reminder): create a Firebase
  project and add an Android app and an iOS app with the same ids as above. Download
  `google-services.json` into `android/app/` and `GoogleService-Info.plist` into `ios/AiTutor/`
  (add the plist to the AiTutor target in Xcode). In Firebase, under Project settings, Cloud
  Messaging, upload your Apple Push Notifications key (an APNs key made in the Apple Developer
  account). In Xcode, add the Push Notifications capability and Background Modes with "Remote
  notifications". Then give the API the service account key, as the main README says under
  "Reminders and notifications". Without these files the app builds and runs, with no
  notifications. iOS pods are linked as dynamic frameworks because React Native Firebase needs it.

  The phone asks whether the app may show notifications when the learner picks a reminder time in
  Account, not at first launch. If they say no, Account says the reminder can't reach the phone and
  offers the phone's settings.

## Tests

```bash
npm run typecheck
npm test
```

The tests render the whole app with a fake API, fake sign-in and a fake live lesson, so they need
no keys, no phone and no network. CI also compiles the Android debug app on every pull request.

## What the phone does differently from the web app

- **Live lesson**: the app asks for the microphone first (Android) or when it turns on (iOS), and
  uses the phone's call audio session. If the microphone is refused, it offers to open Settings.
- **Recordings**: when the API returns a signed link, the recording opens in the phone's player.
  When the API sends the audio bytes itself (local disk storage), the app says to play it in the
  web app.
- **Data export**: the file goes to the system share sheet, so the learner can save it to Files,
  Drive or email.
- **Plans**: Account has a Plans page. On a phone the learner buys through the App Store or Google
  Play (`react-native-iap`), never by card, as the store rules require. The app sends the receipt to
  `POST /v1/billing/iap` before it finishes the purchase, so a purchase the server hasn't recorded
  stays open and comes back with Restore purchases. A plan bought on the web is managed on the web.
- **Age check block**: kept on the phone in AsyncStorage for 24 hours, like the web app's
  browser flag.
