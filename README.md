# Iron Trek

A strength and cardio workout tracker for Android. Build an exercise library, group exercises into routines, plan the week as a schedule, and log workouts set by set with rest timers, a workout clock and progress charts. Everything stays on the device; a routine or schedule can be sent to another phone as a text or QR share code.

It is built with React Native and Expo.

## Disclaimer

This app is vibe coded: the code was written by AI rather than by hand. The developer does have experience in software development without AI, but this was just a quick side project, so he didn't bother programming it himself.

## Features

- **Exercises** measured in reps, time or distance, with per-set defaults, warm-up sets, a rest duration, weight in lbs or kg, a barbell "per side" helper, a bodyweight option that records only the added weight, and muscle groups for filtering.
- **Routines** built from ordered slots. A slot can hold up to five interchangeable exercises (for example Pull-ups or Lat Pulldown), and the one done last is remembered for next time. Neighbouring exercises can be linked into a superset or circuit that shares one rest per round.
- **Schedules** assign routines to each weekday. One schedule is active and drives the Home screen.
- **Workouts** log each set with values filled in from last time, count down timed sets and rests, and ask "How long did you go?" after a timed set so the real time is recorded. The workout and each exercise are timed, and a workout left part-way can be resumed.
- **Background timers**: while a workout is open, a notification shows the running countdown and alerts when it ends, even with the screen off.
- **Home** shows the day's plan and a week card: workouts done against the plan, time trained, and the current streak.
- **Progress** has a calendar of completed, partial and skipped days, a log for each day (where a workout's end time can be corrected), charts per exercise, and an Insights tab with training time per week, typical workout length per routine, and weekly sets per muscle group.
- **Sharing and backup**: share a routine or schedule as a code or QR, import one by scanning, pasting or sharing text into the app, and update a schedule someone shared with you without losing your own changes. The whole database can be backed up to and restored from a JSON file.
- **Theme**: silver accent, light and dark modes, and wallpaper-based colours on Android 12 and newer.

## Requirements

- Node.js (developed on version 22)
- JDK 21, with `JAVA_HOME` pointing at it
- The Android SDK, with `ANDROID_HOME` pointing at it. The build uses NDK 28.2.13676358, which is pinned in `app.json`.
- An Android phone running Android 8.0 or newer, or an emulator

## Build and install on a phone

These steps produce a standalone release build. It carries its own JavaScript, so the phone does not need a connection to this computer once the app is installed.

1. **Prepare the phone** (once). Turn on Developer options and USB debugging, plug the phone in, and accept the "Allow USB debugging" prompt. Check that it is listed as `device`:

   ```bash
   adb devices
   ```

   `adb` is in the SDK's `platform-tools` folder if it is not on your `PATH`.

2. **Install dependencies.** Needed after cloning and whenever `package.json` changes.

   ```bash
   npm install
   ```

3. **Generate the Android project.** The `android/` folder is not in the repository. Run this after cloning and whenever `app.json`, anything in `plugins/`, or a native dependency changes. Never edit `android/` by hand, because this step overwrites it.

   ```bash
   npm run prebuild
   ```

4. **Build the release APK.**

   ```bash
   cd android
   ./gradlew :app:assembleRelease
   ```

   If `JAVA_HOME` is not set, put it in front of the command. On Debian and Ubuntu that is `JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ./gradlew :app:assembleRelease`.

5. **Install it on the phone** (still inside `android/`).

   ```bash
   adb install -r app/build/outputs/apk/release/app-release.apk
   ```

   `-r` updates the app in place and keeps its data.

6. Open **Iron Trek** on the phone.

Things to know:

- **Rebuild after every change.** The JavaScript is bundled into the APK, so an APK built earlier does not contain later changes.
- **More than one device connected** (for example the phone and an emulator): name the target with `adb -s <serial> install -r ...`, using the serial from `adb devices`.
- **`INSTALL_FAILED_UPDATE_INCOMPATIBLE`** means the APK is signed with a different key from the copy already on the phone. The only way past it is to uninstall the app first, which deletes its data, so make a backup from Settings before doing that.
- **Signing.** The release build is signed with the debug keystore from the generated project. That is fine for installing on your own phone but not for uploading to a store.

## Development build

For working on the app, install the debug build once and let it load JavaScript from this computer, so changes show up without rebuilding:

```bash
npm run android    # build and install the development client
npm start          # start Metro for it
```

The development client only runs while Metro is reachable, so it is not the build to carry around.

## Checks

```bash
npm run typecheck    # TypeScript
npm run lint         # ESLint, which also enforces the formatting
npm test             # Jest: logic tests in Node, screen tests with React Native Testing Library
npm run e2e          # Maestro flows in e2e/ (needs a running emulator with the app installed)
```

A single Jest file runs with `npx jest path/to/File.test.ts`, and a single Maestro flow with `maestro test e2e/03_workout.yaml`. The Maestro flows run against whatever build is installed, so rebuild and reinstall the release APK before running them against a JavaScript change.

## Project layout

```
index.ts                  Entry point
app.json                  Expo configuration (application id, splash, NDK version, plugins)
src/
  App.tsx                 Root component
  app/                    AppContainer: hand-written dependency wiring
  domain/
    model/                Immutable models: Exercise, Routine, Schedule, units, muscle groups
    logic/                Pure logic: timing, supersets, warm-ups, week summary, insights, schedule merging
  data/
    db/                   SQLite schema, migrations and the serialised connection
    repository/           WorkoutRepository: all persistence
    settings/             User settings, kept in their own database
    share/                Share code and backup codecs
    sample/               The sample plan that Settings can load
  ui/                     One folder per feature (home, exercises, routines, schedules, progress, workout, settings), plus shared components, navigation and theme
  native/                 TypeScript side of the native module
  testSupport/            Test environment, fakes and UI helpers
modules/irontrek-native/  Local Expo module: workout timer service, tones, shared-text intents, wallpaper colours, document saving
plugins/                  Expo config plugins applied during prebuild
e2e/                      Maestro flows
scripts/                  Icon rendering
docs/AUDIT_REPORT.md      Defects found in the December 2026 audit and how each was fixed
```

## iOS

The JavaScript and the dependencies are kept iOS-compatible, and the native module has a Swift stub, but only Android is built and tested. Building for iOS needs a Mac (`npm run ios`).
