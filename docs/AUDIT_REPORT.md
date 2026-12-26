# Iron Trek audit report

Audit of the React Native app at commit `4ce7c76` (20 Dec 2026). Every source file under `src/`, the native module, the config plugins and the Maestro flows were read. The Kotlin app in `../IronTrek_Andoid` was used as the reference for intended behaviour, and many of the defects below exist there too because the port mirrors it line for line.

Each finding says where it is, what goes wrong, a concrete way to hit it, and the fix. "Confirmed" means it was reproduced with a test or traced end to end through the code. "Plausible" means the reasoning holds but it was not reproduced. Files are linked without line numbers because the fixes move them.

Severity:

- **High**: wrong data is recorded or shown in normal use.
- **Medium**: wrong behaviour that needs a specific but realistic sequence.
- **Low**: edge cases, misleading messages, robustness.

## Fix status

All 58 findings are fixed in the working tree. Nothing has been committed. 52 came out of the audit itself. C1, C2, T2, W8, X4 and X5 were found later, while the new features were being tested, documented and run on the emulator.

| Area | Findings | Fixed | Covered by a new test | Not covered by a test |
| --- | --- | --- | --- | --- |
| Workout engine | W1–W8 | 8 | 7 | W8 (layout) |
| Data layer | D1–D5 | 5 | 5 | |
| Home | H1–H3 | 3 | 3 | |
| Exercise editor | E1–E5 | 5 | 5 | |
| Routine editor and picker | R1–R2 | 2 | 1 | R2 (layout) |
| Sharing and schedule updates | S1–S12 | 12 | 12 | |
| Progress and history | P1–P6 | 6 | 5 | P5 (layout) |
| Settings and platform | T1–T2 | 2 | 2 (T1's backup message, T2) | T1's notification row |
| Shared components | C1–C2 | 2 | 2 | |
| Error handling | X1–X5 | 5 | 5 | |
| Native module | N1–N8 | 8 | 2 (N1's config plugin, N5's busy guard) | N2, N3, N4, N6, N7, N8 and the Kotlin side of N1 and N5 |

What was run after the fixes, before the new features were started:

- `npm run typecheck` and `npm run lint`: clean.
- `npm test`: 18 suites, 324 tests, all passing (249 before the audit).
- `npm run prebuild` followed by `:app:compileDebugKotlin`: the native module and the generated `MainActivity` compile, and the activity contains the new-intent override.

What was run at the end, with the new features in place:

- `npm run typecheck` and `npm run lint`: clean.
- `npm test`: 20 suites, 405 tests, all passing.
- A release build (`:app:assembleRelease`) installed on the `Medium_Phone_API_37.0` emulator, and rebuilt as the last fixes went in.
- `npm run e2e`: all eight Maestro flows pass on the final build. Two failed on the way there, and each turned out to be a defect in the app: `02_exercises.yaml` (X4) and `04_share_import.yaml` (X5). The flows themselves changed in four places: `08_alternatives_timed.yaml` is new, `03_workout.yaml` checks the workout clock and the times in the day log, `06_routines_schedules.yaml` moves an exercise into another slot as an alternative, and `04_share_import.yaml` scrolls down to the Import button, which sits under a schedule's preview.
- The native fixes, by hand with `adb`, on an earlier build than the final one (no native code changed in between):
  - **N6:** opening an `irontrek:` link lands on Import with the code filled in and its preview showing.
  - **N1:** with the app's process killed and its task still in Recents, text shared to the app opens Import with that code. The activity's own intent was still the launcher's, so the text can only have arrived as a new intent.
  - **N3:** a task started by a share, then left, killed and reopened from the launcher, opens on Home and not on the old code.
  - **N2:** during a 45-second rest with the screen off, the `irontrek:workoutDeadline` wake lock was held, "Rest complete" was posted at the deadline, and the lock was let go ten seconds later.
  - **N4:** after a workout is finished the service is gone, its notification is removed and no wake lock is left held.
- The screens, looked at in screenshots at the emulator's own width (411 dp) and at 360 dp: the three new features in light and dark, the validation band (X4), the gradient card after a workout (C2), a long exercise name next to the rest chip (W8), the picker's buttons above the keyboard (R2) and the Progress cards in one column (P5).

What was not verified:

- **A real phone.** The emulator does not put its CPU to sleep the way a phone on battery does. The N2 check shows the wake lock is taken and released when it should be, not that an alert would have been late without it.
- **N5, N7, N8 and the race in N4.** The file picker and styled shared text cannot be driven from `adb`, N8 only happens in a development build, and the N4 check shows that stopping works, not that the old race is gone. All four compile and were checked against React Native's and Expo's Android sources.
- **iOS.** It cannot be built on this machine. T1's changes are in shared TypeScript and its backup message is tested, but nothing was run on an iPhone.

Fixes that went further than the finding, or differently from what it first proposed:

- **H3:** the routine picker in the schedule editor also greys out the routines that are already on the day.
- **E1:** leaving uniform mode copies the uniform row into every set only when that row was edited. When it still matches set 1, differing stored rows are kept (see D2).
- **P2:** deleting some of a completed day's logged exercises downgrades the day to "Partial" as well.
- **S8:** the count is fixed, the wording is not pluralised. The Kotlin app writes "1 routines" and "1 exercises" in the same places and existing tests pin that text.
- **N2:** the wake lock is held by the module from when a deadline is armed, not by the service.
- **X1:** a failed load gets its own "Could not open this …" screen instead of reusing the "not found" one.

## Workout engine

### W1. A timed set can complete itself after switching to an alternative (High, confirmed)

- **Where:** `selectOption` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts).
- **Problem:** A slot can still be switched while its exercise is active and no set is resolved, and a running countdown does not count as resolved. Switching leaves the old option cached with its countdown still marked as running. The ticker and the native wake only look at the selected option, so that countdown is frozen, not stopped.
- **Scenario:** Slot with Plank and Side plank. Start Plank, start set 1's timer, switch to Side plank, switch back. Plank's set 1 shows "Running" with a frozen clock; the next tick sees an end time in the past and marks the set done with the full target, plays the alarm and starts a rest timer, although the set was never performed.
- **Fix:** Stop the slot's countdowns before the selection changes.

### W2. Starting a timed set leaves the rest timer running (Medium, confirmed)

- **Where:** `startCountdown` and `tick` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts).
- **Problem:** Completing a set clears a stale rest, but starting the next timed set does not. The "Rest complete" alarm and full-screen cue then fire in the middle of the set. `tick` also reads the rest from a snapshot taken before it processes sets, so when a set and the old rest end in the same tick, the rest that the finished set just started is cleared.
- **Scenario:** Rest 60 s. Finish set 1, start set 2's 57 s timer straight away (3 s of prep). Both end at 60 s: set 2 finishes, its rest starts and is wiped by the same tick, so there is no rest after set 2.
- **Fix:** Starting a countdown ends the current rest; `tick` re-reads the rest it is about to expire.

### W3. Completing an exercise is not atomic (Medium, confirmed by reading)

- **Where:** `recordResults` and `reopenExercise` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts); `recordProgress`, `updateExerciseDefaults`, `setPreferredOption` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts).
- **Problem:** The progress row, the next-session defaults and the remembered alternative are three separate transactions. If the second or third fails, the exercise stays open with a progress row already written, and "Complete exercise" again logs the session a second time. Undoing a completion has the same shape.
- **Fix:** One repository transaction for completing and one for undoing.

### W4. Finishing can race with an exercise that is still being saved (Low, confirmed by reading)

- **Where:** `finishWorkout` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts); `finish` in [ActiveWorkoutScreen.tsx](../src/ui/workout/ActiveWorkoutScreen.tsx).
- **Problem:** `finishWorkout` skips an exercise whose "Complete exercise" is still writing, counts it as not completed, and can record the day as Partial. Nothing stops a second `finishWorkout` from running alongside the first. A failure is only logged, so the button looks dead.
- **Fix:** Wait for in-flight completions, ignore re-entry, disable the button while finishing, and show a message on failure.

### W5. A rest timer outlives its exercise (Low, confirmed by reading)

- **Where:** `skipExercise` and `finalizeExerciseNow` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts).
- **Problem:** Skipping or completing an exercise while its rest is counting leaves the rest running, so "Rest complete" fires for an exercise that is already over. The controller's own rule is that there is no rest after an exercise's last set.
- **Fix:** Clear the rest when the exercise it belongs to is skipped or completed.

### W6. A resumed session can select an option the user never chose (Low, confirmed by reading)

- **Where:** `SessionCodec.apply` in [WorkoutModels.ts](../src/ui/workout/WorkoutModels.ts).
- **Problem:** Saved entries are matched by exercise id, but the saved "selected" index is applied to whatever slot now sits at that position.
- **Scenario:** Pause a workout with option 2 chosen in slot 1, reorder the routine, resume. The new slot 1 opens on its second option.
- **Fix:** Honour the saved selection only when that option's saved entry matched.

### W7. Start and "undo skip" do not check what state the exercise is in (Low, confirmed by reading)

- **Where:** `beginExercise` and `undoSkip` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts).
- **Problem:** Both set the status unconditionally. A press that lands after the card has changed (a double tap, or a tap queued behind "Complete exercise") can put a completed exercise back to active or pending while its progress row stays, and completing it again logs the session twice.
- **Fix:** Start only from pending; undo only from skipped.

### W8. An exercise's name runs into the rest chip on its workout card (Low, seen on the emulator)

This one was found at the end, in a screenshot from the emulator.

- **Where:** the card headers in [ActiveWorkoutScreen.tsx](../src/ui/workout/ActiveWorkoutScreen.tsx).
- **Problem:** The title block has a margin on its left only. A name that just fills the line ("Dumbbell Bench Press" on a 411 dp wide screen) ends 2 dp short of the "Rest 1m 30s" chip.
- **Fix:** A right margin on the title block, so such a name wraps instead.

## Data layer

### D1. The remembered alternative is written to the wrong slot after an exercise is deleted (Medium, confirmed)

- **Where:** `setPreferredOption` and `deleteExercise` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); `routineToDomain` in [Mappers.ts](../src/data/db/Mappers.ts).
- **Problem:** The workout passes the slot's position in the loaded routine, and the query uses it as the stored `slotOrder`. Deleting an exercise cascades its slot rows away and leaves a gap in `slotOrder`, while the loaded routine is numbered without gaps.
- **Scenario:** Routine: [Warm-up], [Curl DB | Curl cable (default)], [Calf DB (default) | Calf machine]. Delete Warm-up, then train Calf machine. The update lands on the curl slot, clears both of its flags (its default flips to Curl DB), and the calf slot still opens on Calf DB.
- **Fix:** Resolve the stored slot from its position among the routine's surviving slots, and only when the exercise is one of its options.

### D2. A "uniform" exercise hides the per-set values stored after a workout (Medium, confirmed)

- **Where:** `updateExerciseDefaults` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); `setsSummary` in [Formatters.ts](../src/domain/logic/Formatters.ts); `fromExercise` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts).
- **Problem:** Post-workout defaults store what each set actually did but leave `uniformSets` on. Summaries trust the flag and describe every set with set 1's values, and the editor shows only set 1 and writes it to every set on save.
- **Scenario:** Bench 3 × 10 @ 100, log 10, 9, 8. Cards still say "3 sets × 10 · 100 lbs". Rename the exercise and save: the stored 10/9/8 becomes 10/10/10.
- **Fix:** Clear the flag when the stored sets differ, and make the summary and the editor check the sets instead of trusting the flag (existing databases already hold stale flags).

### D3. Restoring a backup resets when each day's outcome was recorded (Low, confirmed)

- **Where:** `restoreEverything` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts).
- **Problem:** Backups carry `completedAt` for completions and the reader parses it, but restore does not pass it on, so every restored outcome is stamped with the restore time. Importing shared history does pass it.
- **Fix:** Pass the backed-up time through.

### D4. A paused workout is lost when the active schedule changes (Low, confirmed)

- **Where:** `findSession`, `observeSessionRoutineIds` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); [HomeViewModel.ts](../src/ui/home/HomeViewModel.ts).
- **Problem:** Sessions are stored per routine, date and schedule, but Home's "Resume" only checks routine and date, and completions are per routine and date.
- **Scenario:** Pause Legs with no active schedule, then activate a schedule that has Legs today. The card says "Resume" and opens a blank workout. After finishing, the stale row keeps the card on "Resume" until the next app start.
- **Fix:** One session per routine and day; resuming under a different schedule adopts the session.

### D5. A failed rollback hides the real error (Low, confirmed by reading)

- **Where:** `write` in [AppDatabase.ts](../src/data/db/AppDatabase.ts).
- **Problem:** If `ROLLBACK` throws (SQLite already rolled the transaction back, for example on a full disk), that error replaces the one that caused the failure.
- **Fix:** Keep the original error.

## Home

### H1. Home keeps showing yesterday after midnight (High, confirmed)

- **Where:** [HomeViewModel.ts](../src/ui/home/HomeViewModel.ts); `effectiveDate` in [SettingsRepository.ts](../src/data/settings/SettingsRepository.ts). The Progress and Day detail view models read the date the same way.
- **Problem:** "Today" is computed when the settings observable emits, and the tab screens stay mounted for the life of the process. Nothing re-reads the date at midnight or when the app returns to the foreground. The Kotlin app re-collects on resume.
- **Scenario:** Use the app Sunday evening, open it Monday morning without it having been killed. Home is labelled Sunday and offers Sunday's routines. A workout started from there is stored under Monday, so the card never shows it as done.
- **Fix:** Re-publish the settings snapshot when the calendar day changes: on return to the foreground and at local midnight.

### H2. Start is offered for routines with no exercises (Low, confirmed by reading)

- **Where:** `TodayRoutineCard` and `QuickStartRow` in [HomeScreen.tsx](../src/ui/home/HomeScreen.tsx).
- **Problem:** A routine whose exercises were all deleted still starts, and lands on the dead-end "Nothing to train" screen. The Routines tab already disables Start for these.
- **Fix:** Disable the action for empty routines.

### H3. The same routine can be added twice to one day (Low, confirmed)

- **Where:** `addRoutine` in [ScheduleEditorViewModel.ts](../src/ui/schedules/ScheduleEditorViewModel.ts); `TodaySection` in [HomeScreen.tsx](../src/ui/home/HomeScreen.tsx).
- **Problem:** Outcomes and sessions are per routine and day, so two entries of one routine share one status and one session. Home keys the cards by routine id, which gives React duplicate keys.
- **Fix:** Refuse a routine that is already on that day and grey it out in the picker; key the cards by position as well, for plans that already contain a duplicate.

## Exercise editor

### E1. Turning off "Same values for all sets" discards what was just typed (Low, confirmed)

- **Where:** `setUniform` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts).
- **Problem:** Only empty per-set rows receive the uniform row. For a saved exercise no row is empty, so the edited uniform values are thrown away. Switching back to uniform also keeps a stale uniform row instead of set 1.
- **Scenario:** Open Bench 3 × 10 @ 100, type 12 reps and 110, switch the toggle off: three rows of 10 @ 100.
- **Fix:** Leaving uniform mode copies an edited uniform row into every set (an unedited one leaves stored rows that differ alone, see D2), and set 1 becomes the uniform row when entering it.

### E2. The editor and the duration dialog disagree about time input (Low, confirmed)

- **Where:** `parseSet` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts); `DurationPickerDialog` in [Dialogs.tsx](../src/ui/components/Dialogs.tsx).
- **Problem:** The editor's Sec field accepts 60–99 but saving rejects it with a generic message, while the dialog accepts the same input. The dialog silently caps at 60 minutes although its own field and the editor allow up to 999.
- **Scenario:** A plank typed as 0 min 90 sec cannot be saved. A 90:00 set becomes 60:00 as soon as "Set duration" is saved during a workout.
- **Fix:** Seconds above 59 simply add up; one shared maximum for both.

### E3. Retyping a two-digit set count wipes the per-set rows (Low, confirmed)

- **Where:** `setSetCount` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts).
- **Problem:** Every intermediate count resizes the rows, so changing 12 to 13 passes through "1" and leaves thirteen copies of set 1.
- **Fix:** Typing only grows the stored rows; the screen shows and saves the first *count* of them.

### E4. A bad weight is reported as a bad reps, time or distance value (Low, confirmed)

- **Where:** `parseSet` and `save` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts).
- **Fix:** Report which field failed.

### E5. Save can run twice (Low, confirmed in the view models)

- **Where:** `save` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts), [RoutineEditorViewModel.ts](../src/ui/routines/RoutineEditorViewModel.ts) and [ScheduleEditorViewModel.ts](../src/ui/schedules/ScheduleEditorViewModel.ts).
- **Problem:** Only `saving` is guarded. Once the write finishes the buttons are enabled again until the screen has finished closing, and a second press on a new item inserts a duplicate.
- **Fix:** Ignore `save` once saved or disposed; keep the buttons disabled.

## Routine editor and exercise picker

### R1. The radio button in the "Add an alternative" picker ignores taps (Medium, confirmed)

- **Where:** [ExercisePickerSheet.tsx](../src/ui/routines/ExercisePickerSheet.tsx).
- **Problem:** `RadioButton.Android` is given no `onPress`, but Paper still makes it touchable, so it swallows the tap and selects nothing. Only tapping the text of the row works. The multi-select checkbox is not affected because Paper disables a checkbox without a handler.
- **Scenario:** Routine editor, "Add an alternative", tap the circle next to an exercise: nothing is selected and "Add" stays disabled. This is the most likely reason alternatives looked unavailable.
- **Fix:** Give the radio button the row's handler.

### R2. The picker cannot shrink, so "Add" can end up under the keyboard (Low, plausible)

- **Where:** [BottomSheet.tsx](../src/ui/components/BottomSheet.tsx); [ExercisePickerSheet.tsx](../src/ui/routines/ExercisePickerSheet.tsx).
- **Problem:** The sheet is capped at 92% of the height left above the keyboard, but nothing inside it may shrink and the list is only capped at 420. Taller content pushes the action row past the sheet's bottom edge.
- **Scenario:** Eight or more exercises in the library, tap Search: the keyboard covers New / Cancel / Add. In landscape three exercises are enough.
- **Fix:** Let the sheet's content and the list shrink.

## Sharing and schedule updates

### S1. An update overwrites a trained exercise when it was trained at exactly the shared numbers (Medium, confirmed)

- **Where:** `mergeExercise` in [ScheduleSync.ts](../src/domain/logic/ScheduleSync.ts).
- **Problem:** When a previous version from the sender is stored, "the recipient has not touched this" is decided only by comparing numbers with that version. Whether the exercise has been trained is passed in but ignored. Training the prescribed numbers leaves them equal, so the exercise counts as untouched.
- **Scenario:** Import Bench 3 × 8 @ 100 and train 8, 8, 8 @ 100. The sender's own workouts move their copy to 6, 6, 5 @ 140 and they share again. "Update my copy" rewrites the recipient's Bench to 6 @ 140, 6 @ 140, 5 @ 140, although the screen promises "Your weights, reps, history and own edits stay as they are". An exercise trained at 8, 8, 7 keeps its numbers.
- **Fix:** A trained exercise keeps its numbers with or without a stored version.

### S2. An update adds a second copy of an exercise the routine already has (Medium, confirmed)

- **Where:** `mergeSlots` in [ScheduleSync.ts](../src/domain/logic/ScheduleSync.ts); `pairExerciseByName` in [SyncIdAlignment.ts](../src/domain/logic/SyncIdAlignment.ts); `importRoutineTx` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts).
- **Problem:** A code without ids (the Kotlin app's, or a legacy one) is imported with one exercise row per place the exercise is used, while pairing matches each exercise in the code with one row only. In every other routine that uses it, the exercise then looks new and is inserted next to the recipient's same-named one. The same happens whenever one phone stores an exercise once and the other stores it per routine.
- **Scenario:** Import a Kotlin code with Push [Bench, Row] and Back [Row], then "Update my copy" with the very same code. Back becomes [Row, Row] and the result says "1 routine updated".
- **Fix:** A same-named exercise that is already in the routine and paired with nothing else in it stands in for the incoming one. Importing a code without ids stores identical exercises once.

### S3. Linking items in one plan unlinks another plan from the same sender (Medium, confirmed)

- **Where:** `releaseAdoptedSyncIdsTx` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts).
- **Problem:** After an update in which the copy adopts any of the sender's ids, every row outside that schedule sharing any id with it gets a fresh id, not only the ids adopted in that update.
- **Scenario:** Plans A and B from one sender both contain Push. Updating A pairs one of the recipient's own exercises by name, which strips the ids from B's Push and its exercises. When the sender later adds Curl to Push and shares B again, the update reports "1 exercise added, 1 routine updated", but B is unchanged and A's Push gains Curl.
- **Fix:** Release only the ids adopted in this update, plus those of a copy the link was moved away from (S4).

### S4. Updating a different schedule than the linked copy rewrites the linked copy (Low, confirmed)

- **Where:** `updateSharedSchedule` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); `ScheduleMerger` in [ScheduleSync.ts](../src/domain/logic/ScheduleSync.ts).
- **Problem:** Items the chosen schedule lacks are looked up in the whole library by id, which finds the linked copy's rows. They are merged as a first update (the sender's version wins) and then assigned to the chosen schedule, so the two schedules share rows.
- **Scenario:** "Plan" is the linked copy with a customised Bench (renamed, own rest time). Scan the code, tap Change, pick "Other". Plan's Bench is reset to the sender's version, and Other now uses Plan's Push routine instead of getting its own.
- **Fix:** Keep the linked copy's rows out of the lookup when another schedule is being updated; the chosen schedule gets its own rows and the old copy is unlinked as a whole.

### S5. A backup file opens in Import as an empty schedule (Low, confirmed)

- **Where:** `decode` in [ShareCodec.ts](../src/data/share/ShareCodec.ts).
- **Problem:** Any JSON with a `routines` or `r` key is read as a legacy schedule. A backup file has a `routines` list of a different shape.
- **Scenario:** Import, Open file, pick an Iron Trek backup. The preview shows "Schedule · 0/7 training days", and Import creates an empty schedule and makes it the active one.
- **Fix:** Reject backups with a pointer to Settings → Restore, and reject a legacy schedule that contains no routines.

### S6. A first update clears the recipient's rep ranges when the code has none (Low, confirmed)

- **Where:** `mergeExercise` in [ScheduleSync.ts](../src/domain/logic/ScheduleSync.ts).
- **Problem:** Without a stored previous version, a missing rep range is read as "the sender removed it". The Kotlin app never writes rep ranges, so every code from it has none.
- **Scenario:** Ranges of 8–12 set on this phone, then the plan is updated from a friend's Kotlin code: every paired exercise loses its range.
- **Fix:** On a first update a missing range leaves the recipient's range alone.

### S7. Codes without dates move the schedule's start date to today on every update (Low, confirmed)

- **Where:** `legacyScheduleFromJson` in [ShareCodec.ts](../src/data/share/ShareCodec.ts); `mergeDetails` in [ScheduleSync.ts](../src/domain/logic/ScheduleSync.ts).
- **Problem:** A code with no dates decodes with today as its start and no end, and the merge treats both as the sender's values.
- **Scenario:** A copy running 5 Jan – 31 Dec is updated from a legacy code on 4 Oct: it now runs from 4 Oct with no end. The next update moves the start again.
- **Fix:** Remember that the code carried no dates and keep the recipient's.

### S8. The import preview always says "1 routines" (Low, confirmed)

- **Where:** `allRoutines` in [Schedule.ts](../src/domain/model/Schedule.ts); `Preview` in [ImportScreen.tsx](../src/ui/schedules/ImportScreen.tsx).
- **Problem:** Routines are counted by database id, and every routine in a decoded code has id 0.
- **Fix:** Tell unsaved routines apart by identity. The label itself stays unpluralised, like the Kotlin app's.

### S9. A failed import is shown as a success and cannot be retried (Low, confirmed)

- **Where:** `import` in [ImportViewModel.ts](../src/ui/schedules/ImportViewModel.ts); [ImportScreen.tsx](../src/ui/schedules/ImportScreen.tsx).
- **Problem:** The failure text is stored in the field that means "done", which also disables the button and relabels it "Imported" or "Updated".
- **Scenario:** The schedule to update is deleted before the press. The screen shows "Import failed: Schedule not found" in the success colour with a disabled "Updated" button.
- **Fix:** Keep failures in their own field, show them as errors, and leave the button enabled.

### S10. An import's result can be shown against a different code (Low, confirmed in the view model)

- **Where:** `import` in [ImportViewModel.ts](../src/ui/schedules/ImportViewModel.ts).
- **Scenario:** Press Import for Plan One and paste Plan Two before the write finishes. The screen shows Plan Two's preview with "Imported schedule "Plan One"" and a disabled "Imported" button, although Plan Two was never imported.
- **Fix:** Apply the result only if the code is still the one that was imported.

### S11. "Delete with contents" also deletes workout history without saying so (Low, confirmed)

- **Where:** `deleteSchedule` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); the delete dialog in [ScheduleListScreen.tsx](../src/ui/schedules/ScheduleListScreen.tsx).
- **Problem:** Removing the exercises nothing else uses also removes their logged sessions. The dialog only mentions routines and exercises, while the single-exercise delete dialog does warn about history.
- **Fix:** Say so in the dialog.

### S12. Copy and Send can use the old code while "Include my progress" is being applied (Low, plausible)

- **Where:** `setIncludeProgress` in [ShareViewModel.ts](../src/ui/schedules/ShareViewModel.ts); [ShareScreen.tsx](../src/ui/schedules/ShareScreen.tsx).
- **Problem:** The switch flips at once, but the code on screen is still the previous one until the new one is built.
- **Scenario:** Turn the switch on with a long history and tap Send straight away: the code without history is sent while the switch shows on.
- **Fix:** Disable Copy and Send while the code is being rebuilt.

## Progress and history

### P1. History is ordered and dated by when it was saved, not by the day it belongs to (Medium, confirmed)

- **Where:** `observeProgressForExercise`, `observeProgressSummaries`, `observeSparklines`, `getLatestProgress` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); `buildProgressCards` in [ProgressViewModels.ts](../src/ui/progress/ProgressViewModels.ts).
- **Problem:** Charts, "latest" figures, percent change and the "last trained" label all follow the save time. The session's own date is only used for axis labels.
- **Scenario:** On 20 Dec, with the date override set to 10 Dec, log Squat 150 while a 15 Dec session at 200 exists. The chart runs "Dec 15 = 200 → Dec 10 = 150", the headline shows the 10 Dec session as the latest, and the card reads −25% and "Today".
- **Fix:** Order by session date, then save time. Take "last trained" from the latest session date.

### P2. Deleting a day's last logged exercise leaves the routine marked completed (Low, confirmed)

- **Where:** `deleteProgressEntry` in [WorkoutRepository.ts](../src/data/repository/WorkoutRepository.ts); [DayDetailScreen.tsx](../src/ui/progress/DayDetailScreen.tsx).
- **Problem:** Nothing removes a single day outcome. After deleting everything logged for an accidental workout the day still counts as completed, and only "Clear workout history" removes it.
- **Fix:** Deleting a logged exercise re-checks that routine's outcome for the day: it is removed when nothing is left, and a completed day with something left becomes partial.

### P3. Changing an exercise's metric relabels its older history (Low, confirmed)

- **Where:** `ExerciseProgressViewModel` in [ProgressViewModels.ts](../src/ui/progress/ProgressViewModels.ts); [ExerciseProgressScreen.tsx](../src/ui/progress/ExerciseProgressScreen.tsx).
- **Problem:** Sessions are stored with the metric they were logged in, but the charts format every session with the exercise's current metric.
- **Scenario:** Plank logged as 200 reps, then switched to Time and logged at 90 s. The old session is charted as "3:20" and the record reads "PR 3:20".
- **Fix:** Chart only sessions logged in the current metric and say how many are left out.

### P4. Day detail shows a phantom section when a routine is on a day twice (Low, confirmed)

- **Where:** `buildDayDetail` in [ProgressViewModels.ts](../src/ui/progress/ProgressViewModels.ts).
- **Problem:** Each occurrence gets a section. The first claims everything logged, so the second lists every exercise as not done, and the two share list keys. See H3 for how the duplicate gets there.
- **Fix:** One section per routine.

### P5. Progress cards touch each other on narrow phones (Low, confirmed by reading)

- **Where:** `ProgressGridTab` in [ProgressScreen.tsx](../src/ui/progress/ProgressScreen.tsx).
- **Problem:** The only vertical spacing is on the row wrapper, which exists only with two or more columns. At 360 dp wide the grid has one column.
- **Fix:** Put the gap on the list itself.

### P6. Status badge text is hard to read in the light theme (Low, computed)

- **Where:** `LIGHT_STATUS` in [AppPalette.ts](../src/ui/theme/AppPalette.ts); `StatusBadge` in [Common.tsx](../src/ui/components/Common.tsx).
- **Problem:** Badges draw the status colour on its own container tint. In the light theme "Partial" is 3.0:1, "Completed" 4.3:1 and "Skipped" 4.4:1, below the 4.5:1 expected for small text. The dark theme is fine.
- **Fix:** Darker inks for badge text; dots and calendar tints keep their colours.

## Settings and platform

### T1. iOS: "Backup saved" after cancelling, and notifications always shown as allowed (Low, by reading only)

- **Where:** `saveTextDocument` in [Documents.ts](../src/ui/common/Documents.ts); `NotificationStatusRow` in [SettingsScreen.tsx](../src/ui/settings/SettingsScreen.tsx); the Swift stub in `modules/irontrek-native/ios`.
- **Problem:** Off Android the backup goes through the share sheet, which reports nothing about what the user did, and the function returns "saved" regardless. The iOS module answers "notifications are enabled" unconditionally.
- **Fix:** Show "Backup saved" only when the save is known to have happened, and show the notification row only where the platform can answer. iOS cannot be built on this machine, so this is not run.

### T2. A new schedule starts on the device's date while the date override is on (Low, confirmed)

This one was found at the end, while the project notes were being brought up to date. The Kotlin app does the same.

- **Where:** `initialScheduleEditorState` in [ScheduleEditorViewModel.ts](../src/ui/schedules/ScheduleEditorViewModel.ts); [ScheduleEditorScreen.tsx](../src/ui/schedules/ScheduleEditorScreen.tsx).
- **Problem:** Every other screen takes "today" from settings, which is the override date when one is set. The schedule editor filled in a new schedule's start date from the device's clock.
- **Scenario:** Set the date override to last Monday and create a schedule. Its start date shows the real date. Saved like that, the app's "today" falls before the schedule starts, so the Progress calendar leaves those days out of the schedule's range.
- **Fix:** The editor is given the app's date.

## Shared components

### C1. Dialog buttons miss Paper's layout, and an open dialog logs an error each time it redraws (Low, confirmed)

This one was found after the rest of the report was written, by the tests for the timed-set question: they are the first to type into a dialog.

- **Where:** `AppDialog` in [Dialogs.tsx](../src/ui/components/Dialogs.tsx), which every dialog in the app is built on (confirmations, the duration picker, the text prompt, the schedule delete choice, the import target picker).
- **Problem:** Paper's `Dialog.Actions` styles its direct children: it makes each button compact and puts 8 px between it and the next. `AppDialog` is handed the buttons inside a fragment and passes that fragment on as the only child, so the fragment receives those props and the buttons receive none. They keep the standard 64 px minimum width with no gap, and React logs "Invalid prop `compact` supplied to `React.Fragment`" whenever an open dialog redraws.
- **Scenario:** In a development build, open the rest picker during a workout and type a digit: the error is logged on every keystroke. The layout difference is there in every build. It was read from the rendered styles in a test, not looked at on a device.
- **Fix:** Take the buttons out of the fragment before handing them to `Dialog.Actions`.

### C2. The gradient card keeps its first size when it grows (Medium, confirmed on the emulator)

This one was found on the emulator, on the Home screen after a finished workout. The component is unchanged from the audited commit, and so is the status line that makes the card grow.

- **Where:** `HeroSurface` in [HeroSurface.tsx](../src/ui/components/HeroSurface.tsx): the card for today's routine on Home, the rest-day card, the summary on an exercise's progress screen and the cue card in a workout.
- **Problem:** The gradient is an SVG laid over the card and sized with `width="100%"` and `height="100%"`. On the emulator it kept the size it was first drawn at. When the card got taller afterwards, the added strip at the bottom had no background at all: the gradient ended inside the card with square corners, and the last rows of white text sat on the page colour.
- **Scenario:** Finish or skip today's routine and go back to Home. The card gains a status line ("Completed", "Partial" or "Skipped") and its last exercise row hangs below the gradient. It is still like that after waiting and after scrolling.
- **Fix:** The card measures itself and draws the gradient at that size. It also has the accent colour as a plain background, which covers the one frame before it has been measured.

## Error handling

### X1. A failed load leaves the editors on a spinner (Low, confirmed by reading)

- **Where:** `load` in [ExerciseEditorViewModel.ts](../src/ui/exercises/ExerciseEditorViewModel.ts), [RoutineEditorViewModel.ts](../src/ui/routines/RoutineEditorViewModel.ts) and [ScheduleEditorViewModel.ts](../src/ui/schedules/ScheduleEditorViewModel.ts).
- **Problem:** `load` has no catch, so a rejected read leaves `loading` on forever with Save disabled.
- **Fix:** Leave the loading state and show a "Could not open this …" screen.

### X2. Failed actions on list and share screens do nothing visible (Low, plausible)

- **Where:** delete, duplicate, activate and clear-history handlers in [ExerciseListScreen.tsx](../src/ui/exercises/ExerciseListScreen.tsx), [RoutineListScreen.tsx](../src/ui/routines/RoutineListScreen.tsx) and [ScheduleListScreen.tsx](../src/ui/schedules/ScheduleListScreen.tsx); paste and "Change" in [ImportScreen.tsx](../src/ui/schedules/ImportScreen.tsx); copy in [ShareScreen.tsx](../src/ui/schedules/ShareScreen.tsx); entry delete in [DayDetailScreen.tsx](../src/ui/progress/DayDetailScreen.tsx).
- **Problem:** The promises are discarded with `void` and have no catch. A failure closes the dialog, leaves an unhandled rejection, and tells the user nothing.
- **Fix:** Catch and report on the screen.

### X3. A setting that fails to save looks saved (Low, plausible)

- **Where:** `edit` in [SettingsRepository.ts](../src/data/settings/SettingsRepository.ts); the setters in [SettingsViewModel.ts](../src/ui/settings/SettingsViewModel.ts).
- **Problem:** The new value is published before it is written and is not taken back if the write fails, so the switch stays flipped until the next launch.
- **Fix:** Restore the previous value on failure and show a message.

### X4. A validation message is off screen when Save is tapped in the app bar (Low, confirmed on the emulator)

This one was found when the Maestro flows were run at the end. `02_exercises.yaml` taps Save on an empty form and expects to see the message, and it failed. The message is in the same place in the audited commit, so this is not something the fixes introduced.

- **Where:** [ExerciseEditorScreen.tsx](../src/ui/exercises/ExerciseEditorScreen.tsx), [RoutineEditorScreen.tsx](../src/ui/routines/RoutineEditorScreen.tsx) and [ScheduleEditorScreen.tsx](../src/ui/schedules/ScheduleEditorScreen.tsx); `ScreenScaffold` in [ScreenScaffold.tsx](../src/ui/components/ScreenScaffold.tsx).
- **Problem:** Each editor offers Save in the app bar and again at the foot of the form, and showed its message just above the lower button. The forms are longer than a screen, so from the app bar the message is below the fold. A missing name at least turns the name field red. For the other messages ("Enter between 1 and 30 sets.", "Enter a valid weight for each set.", "Add at least one exercise.") nothing visible changes, and Save appears to do nothing.
- **Scenario:** New exercise, type a name, clear the set count, tap Save in the app bar.
- **Fix:** The message is shown in a band under the app bar, outside the scrolling form, and is announced to screen readers.

### X5. The result of an import is added below the bottom of the screen (Low, confirmed on the emulator)

This one was also found by the Maestro flows. `04_share_import.yaml` taps Done straight after updating a schedule and could not find it. The screen's layout is the same in the audited commit.

- **Where:** [ImportScreen.tsx](../src/ui/schedules/ImportScreen.tsx).
- **Problem:** The outcome is added under the Import button: the result line and Done, or the failure text. A schedule's preview is longer than the screen, so the button is reached by scrolling to the bottom, and whatever is added under it lands at or past the bottom edge. A successful import at least changes the button's label. A failed one changes nothing the user can see, so it looks like a tap that did nothing.
- **Scenario:** Paste a code for a schedule that is already on the phone, scroll down and tap "Update my copy". On the emulator the result line sat on the bottom edge of the screen and Done was below it.
- **Fix:** The page scrolls down to the outcome when it appears.

## Native module (Android)

These were found by reading the Kotlin module against React Native's and Expo's Android sources. None could be exercised by the Jest suites, which run without the native build. The fixes for N1, N2, N3, N4 and N6 were checked on the emulator afterwards (see "Fix status").

### N1. A code shared to the app is dropped when the app has to cold-start into its existing task (High, confirmed by reading)

- **Where:** `OnNewIntent` and `consumeInitialSharedText` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt); [SharedText.ts](../src/ui/navigation/SharedText.ts).
- **Problem:** The activity is `singleTask`. When its process has been reclaimed but the task is still in Recents, Android recreates the activity with its original intent and hands the new share to `onNewIntent` before JavaScript exists. React Native drops an `onNewIntent` that arrives before its context is ready, so the module never sees it, and the launch intent it reads later is the old one.
- **Scenario:** Use the app, leave it for long enough that Android reclaims the process (the usual state when a friend sends a code), then share a code to Iron Trek from a chat. The app opens on Home and nothing is imported.
- **Fix:** Catch new intents in the activity itself (through a config plugin, because `android/` is generated) and hold the text in the module until JavaScript asks for it.

### N2. Rest and timed-set alerts can be late when the screen is off (Medium, confirmed by reading)

- **Where:** `scheduleWake` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt); [WorkoutTimerService.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/WorkoutTimerService.kt).
- **Problem:** The wake-up that ends a countdown in the background is a `Handler.postDelayed`, whose clock stops while the device sleeps. The foreground service keeps the process alive but does not keep the CPU awake, and nothing holds a wake lock or sets an alarm. The Kotlin app has the same design.
- **Scenario:** Start a 90 s rest and press the power button with the phone on battery. If the device suspends, the notification's countdown runs past zero and "Rest complete" only sounds when something else wakes the phone.
- **Fix:** The module holds a partial wake lock from the moment a deadline is armed until about ten seconds after it (three hours at most), and lets go as soon as the deadline is handled or cancelled.

### N3. An old shared code can reopen on every cold start (Low, confirmed by reading)

- **Where:** `initialIntentConsumed` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt).
- **Problem:** "The launch intent was already handled" is an in-memory flag. Android keeps the activity's original intent across process death, so a task that was created by a share hands the same code out again after every cold start. The flag also survives into a new activity created in a process the workout service kept alive, where a fresh share is then ignored.
- **Fix:** Remember the handled launch intent durably, keyed by task and text.

### N4. Stopping the workout notification can race a queued update (Low, plausible)

- **Where:** `stop` and `update` in [WorkoutTimerService.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/WorkoutTimerService.kt); `finishWorkout` in [ActiveWorkoutController.ts](../src/ui/workout/ActiveWorkoutController.ts).
- **Problem:** Updates are `startForegroundService` calls answered later on the main thread, while stop is a direct `stopService`. If the stop lands before the last start has been answered, Android kills the app for not calling `startForeground`. Finishing a workout sends a burst of updates right before the stop.
- **Fix:** Send the stop through the service as a command, so it is handled in order behind the updates.

### N5. Backups are written on the UI thread, and a double tap leaves an empty file (Low, confirmed by reading)

- **Where:** `saveDocument` and `OnActivityResult` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt); `backUp` in [SettingsScreen.tsx](../src/ui/settings/SettingsScreen.tsx).
- **Problem:** The file is written inside the activity-result callback, which runs on the main thread, so a slow or cloud-backed location freezes the app. A second "Back up to file" tap opens a second picker and abandons the first request, which leaves a 0-byte file if both are confirmed.
- **Fix:** Write off the main thread; ignore the row while a backup is in progress.

### N6. `irontrek:` links open the app and then do nothing (Low, confirmed by reading)

- **Where:** `scheme` in [app.json](../app.json); `sharedText` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt).
- **Problem:** Share codes start with `irontrek:` and the app registers itself for that scheme, but only "send text" intents are read.
- **Scenario:** Scan a share QR code with the system camera and choose "Open with Iron Trek": the app opens on Home.
- **Fix:** Treat an opened `irontrek:` code like shared text.

### N7. Shared text with formatting is ignored (Low, confirmed against the platform contract)

- **Where:** `sharedText` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt).
- **Problem:** `EXTRA_TEXT` is a `CharSequence`. Reading it with `getStringExtra` returns null when the sending app passes styled text.
- **Fix:** Read it as a `CharSequence`.

### N8. Reloading JavaScript during a workout leaves the notification behind (Low, development only)

- **Where:** `OnDestroy` in [IronTrekNativeModule.kt](../modules/irontrek-native/android/src/main/java/io/github/montypythonii/irontrek/nativemodule/IronTrekNativeModule.kt).
- **Problem:** A reload tears JavaScript down without unmounting the workout screen, so nothing stops the service and its "Skip rest" action goes nowhere.
- **Fix:** Stop the service when the module is destroyed.

## Test coverage gaps

The 249 existing tests pass and cover the codecs, the repository's happy paths, the merge rules for linked copies and the main workout flow. The defects above sat in places no test reached:

- **Time passing:** no test moved the wall clock under the Home or Progress view models (H1).
- **Timers interacting:** rest and timed sets were tested one at a time, never overlapping, and never across a switch of alternative (W1, W2).
- **Gaps in stored data:** `setPreferredOption` was only tested on a routine with no deleted exercises (D1); `uniformSets` was only tested by flipping the flag by hand (D2).
- **Asymmetric plans:** no merge test had an exercise shared between routines on one phone only, two plans from one sender, or an update of a copy other than the linked one (S2 to S4).
- **Editors:** the per-set and uniform toggle, set-count typing and the picker sheet had no tests (E1, E3, R1).
- **Failure paths:** nothing made a repository or settings call fail (W3, S9, X1 to X3).
- **Native code:** not reachable from Jest; the Maestro flows cover the happy paths only.

Each fix adds a test where the code can be reached from Jest; the table under "Fix status" lists the ones that could not be.

## Checked and found sound

- Share and backup codecs round-trip every field, and the legacy readers accept the formats the comments claim.
- Foreground-service type, permissions and channels are right for the target SDK; every `PendingIntent` is immutable.
- TypeScript, Kotlin and Swift declarations of the native module agree, and every caller handles the module being absent.
- All 173 `testID` references in the Maestro flows exist in `src`.
- "Reset exercise defaults" copying set 1's note to every set is consistent with how the editor's uniform mode stores notes, so it is left as is.
