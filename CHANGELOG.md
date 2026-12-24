# Changelog

All notable changes to this project are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Changes to the output spreadsheet
layout, the output file naming scheme, the extraction JSON schema, or the minimum Python version
count as breaking.

## [Unreleased]

### Added

- **The things volunteers write beside "Other (write-in)" reach the spreadsheet.** The iPhone app
  reads the words with Apple's text reader, on the phone, shows them on the checking screen where
  they can be corrected, and lists them on a new Write-ins sheet: each thing, how many, and the
  same things added up over all the cards. Handwriting is hard to spell, so some words are off
  until somebody fixes them. This list was at the foot of the Provenance sheet before, and only
  held what somebody typed in. The numbers in the chapter's template do not change.

### Changed

- **The iPhone app makes people check the doubtful boxes.** The spreadsheet cannot be made until
  every box on the review list has been checked: a number typed, "Nothing there", or Next on the
  number already in it. Until then the cards screen's button reads "Check the N boxes left" and
  goes to the first of them. Before, the list could be skipped altogether.

- **The apps show only the least-sure 20% of boxes.** Every box is ranked by how sure the
  reader is, and only the least confident fifth of a scan goes on the review list, plus any box
  with nothing read; the rest are taken as read. Before, everything under a fixed 0.45 was shown,
  about 36%. On Seaport 6.13 the list goes from 31 boxes to 14. Measured on the 28 scans, about
  440 more numbers that disagree with the typed sheets reach the spreadsheet unchecked. The
  desktop browser tool still uses the fixed 0.45.

- **Two or three tally strokes in the number box are no longer taken as a 1.** The reader
  erased strokes near the box's sides as if they were its printed lines, so "||" came out as a
  confident 1 that nobody saw. Such boxes are now counted (three strokes or more) or shown.
  Across the 28 scans, 15 fewer wrong numbers reach the spreadsheet unseen; 3 boxes read right
  are now shown as well.

- **A "1" that is really a pen line or printing is shown, not taken as read.** Two volunteers
  struck out their TOTAL column with a line drawn down it, and every box along it was read as a
  confident 1 that nobody saw. A printed line or band across a box, or a torn patch of card, did
  the same. Now a 1 whose stroke runs on well above and below its box, or that is a solid block
  of ink too wide to be a pen stroke, is shown on the review screen with the 1 still in it. No
  value changes. Across every scan that shows 19 more boxes, all of them empty or struck out by
  eye, and moves nothing that was read right; on the test scan it shows the three phantoms there
  and leaves a real 1 beside a printed line alone.

- **Numbers written in light pencil are read.** The digit reader counted a pixel as ink only
  well below the paper, and light pencil sits just under it, so a plainly legible "26" or "19"
  reached the volunteer as "nothing read" with a 1 in it. Where the first look finds nothing, a
  second one now counts lighter ink, reads at most two digits, and always shows what it read.
  Across every scan that puts the right number in 59 boxes that got the placeholder, against 23
  where the placeholder happened to be right, and nothing that was read before changes.

- **Tally marks drawn in the number box are counted, not read as 111.** Some volunteers draw
  their tally in the TOTAL box, and the digit reader took each stroke for a 1: "|||" arrived in
  the box as 111. Where it reads nothing but 1s and the tally space beside the box is empty, the
  strokes are now counted instead, and three or more become the count. Across every scan that
  changes 39 boxes, all of which held 11 or 111. Read by eye, and again blind by three independent
  readers, 37 now hold the right number and 2 are a stroke short. In both apps they are still shown
  on the review screen, tagged "counted: check it", because three uprights in the box are
  occasionally the number 111. Two uprights are left as 11: by the chapter's own sheets they are an
  eleven as often as a two.

- **Numbers written against the box's left edge keep their first digit.** The digit reader used
  to see only the printed TOTAL box, minus a margin blanked to hide its lines, and a number
  started on the left line lost its first digit — 67 read as 7, 24 as 4, a half-cut 8 as 3. It now
  gets room around the box, keeps only the ink that belongs to it, and removes the printed lines
  by their shape. Measured on every scan, each read by a model that never saw it: 165 more cells
  read right, and 164 fewer wrong numbers taken off the review list (766 against 930).
- **A 1 written close to the next digit is read as its own digit.** A 1 is so thin that "14" or
  "12" still looked like one digit to the cutter, and was read — confidently — as 4 or 2. Measured
  the same way: 35 more cells read right, and of the 34 more taken off the review list, 30 right.
- **A reading made only of 1s (11, 111, …) is always shown to a person.** It is usually tally
  marks drawn in the number box: of 99 such readings that were being taken as the answer, 80 were
  wrong.

- **The handwritten-digit reader is now a small convolutional net**, trained on the public MNIST
  digits and then the chapter's own (`scripts/train_digits_cnn.py`), in place of nearest-neighbour
  matching against 3,325 crops. Read by eye on a random 300 digits, it misreads 8 of the 228 it
  would auto-accept at 0.45, where the old reader misread 19 of 232. It hides a little less of
  each scan — 43% of the test scan against 48% — so a reviewer gets slightly more cells to check.
  `AUTO_ACCEPT` is unchanged. The model file drops from 3.5MB to 1.4MB and no longer contains any
  volunteer's handwriting, only weights trained on it.

- **`AUTO_ACCEPT` lowered from 0.75 to 0.45**, on the owner's instruction, to take about half of
  a scan's cells off the review list. Measured with `autoaccept-coverage.mjs` on the three
  reference scans, it hides 219 of 453, 410 of 632 and 331 of 450 cells, against 162, 378 and 297
  before; the reviewer is left 234, 222 and 119 cells to check. "About half" is the first scan's
  figure — the other two hide two thirds and three quarters, because how much a threshold hides
  depends on how much the digit reader answered on that scan.

  **This is the first setting of this constant that is below what the digit reader has been
  measured at.** Its precision table in `HANDOFF.md` covers 86% at the top band and 84% just
  below; everything newly hidden falls under both, and how often those readings are right has
  never been counted. The wrong-values-per-scan figures that went with 0.75 — about 26, 60 and 47,
  reaching the spreadsheet with nobody looking at the handwriting — are therefore a floor and not
  an estimate. `audit-prefills.mjs` is the instrument for counting the real rate, and counting it
  is the thing to do before a chapter files a cleanup from this setting.

- **Both apps read a scan to the same pixels, and so offer the same boxes.** The iOS and
  Android apps cut different cells from the same PDF: 48 against 50 on a 10-page scan, 349
  against 346 on a 52-page one, and so a different list of boxes to check. Each page was drawn
  through the web engine, which decoded the scan's JPEG with its own decoder and resized it by
  a fraction of a percent with its own filter. A page that is one scanned image -- every page of
  every chapter scan -- is now taken as the scanner's own pixels, decoded by pdf.js's own code,
  and comes out identical on both: 52 and 52, 366 and 366. Measured on all 28 scans, the
  scanner's pixels find 234 more boxes that hold a number the chapter typed up, and read the
  boxes found either way as well as before.

### Added

- **Exports carry the boxes volunteers checked, to train a better reader.** Each spreadsheet
  from the apps now has a hidden "Training" sheet: every box a person was shown and settled, its
  final number, and a picture of the box. `scripts/training-from-exports.mjs` turns collected
  exports into training digits for `scripts/train_digits_cnn.py`. The chapter's typed sheets are
  wrong for about one box in five, which is what stopped a bigger reader from learning more;
  numbers settled with the picture in view are the clean labels that were missing.

- **`scripts/cell-cache.mjs` and `reading-accuracy.mjs --cache`.** The end-to-end measure spent
  almost all of its eight minutes registering pages that do not change between two versions of a
  reader. The cache registers every matched scan once and keeps each offered cell with a margin
  around it; `--cache` then gives the same figures in under a minute, and the same cells: none of
  the 7,180 differ from a whole-page run.
- **`scripts/audit-box-tallies.mjs` and `eye-labels/box-tallies.json`**: the 277 boxes read as
  all 1s, read by eye, and the instrument that scores the box counter against them and lists any
  box the labels do not cover yet.

- **A version number at the foot of both apps' first screen**, "Version #73": `#` and the newest
  pull request in the code the app was built from. `sync-web.sh` works it out from the git history
  with `scripts/app-version.sh` and writes it into the app's bundle on every build, so it counts
  up by itself; a build made without the sync step shows none rather than a wrong one.

- **Tally for Android** (`android/`). The iOS app's eight screens, screen for screen and word for
  word, in Jetpack Compose, driving the same `src/engine.ts` in a headless WebView — there is still
  one implementation of the reading and one set of measurements. The only change on the web side
  is the name of the mailbox the engine answers into (`window.tallyAndroid`). The app has **no
  INTERNET permission**, so "the scan stays on this phone" is enforced by the operating system;
  Google Drive is left out of this build for that reason, and the system picker and share sheet
  reach Drive through the Drive app instead. Scans arrive by the document picker, the share
  sheet or "Open with"; photographing the cards is built on ML Kit's document scanner and gated
  behind `-Ptally.beta=true`, as the iOS camera is, until capture resolution is measured.

- **Send the finished spreadsheet back to the same Drive folder.** *Save to
  Drive* on the finish screen, beside *Send it on*. The other direction of the
  capture screen's button and it costs nothing extra in consent: `drive.file` is
  the scope for files an app creates as much as for files somebody picks, so the
  volunteer sees the same one line on the same screen. The destination folder has
  to be chosen in the picker rather than taken from the configured folder id —
  under `drive.file` knowing a folder's id is not access to it, and only the
  picker can grant that. Off unless the build was configured, like the rest of it.

- **The same Drive folder, from the iOS app.** *Choose from Drive* on the capture
  screen, under the PDF picker. Google's consent screen, then the picker on the
  chapter's folder, then the scan downloads with a progress bar and goes into the
  ordinary reading path — downstream it is indistinguishable from a file that was
  AirDropped, because it is the same `read(pdf:)`. Same `drive.file` scope as the
  web tool and the same refusal of `drive.readonly`: the picking happens in
  Google's Picker, served from `docs/ios-picker.html` on this project's Pages
  site, because that scope cannot list a folder and the Picker has no native iOS
  counterpart. Sign-in is native — PKCE, an iOS client with no secret, no refresh
  token, and the token held in memory until the app quits. **Off unless the build
  was configured with a Google project**, and a build without one makes no network
  call of any kind. Setup is in `docs/google-drive-ios.md`.

- **Pick a scan out of the chapter's shared Google Drive folder.** The scans are
  already in Drive, so the data-entry volunteer was downloading one to their
  laptop purely in order to drag it back into the page. The button skips that:
  the picker opens on the shared folder and the bytes go straight into the tab.
  This is the only path through the web tool with a third party in it, so the
  boundaries are drawn tightly and stated in the interface. The scan is not
  uploaded — it is *downloaded*, from a folder that already holds it, and read
  in the browser like a dragged-in file; there is still no server. The scope is
  `drive.file`, which reaches the files somebody picks and nothing else in their
  Drive, rather than `drive.readonly`, which would have been fewer lines and
  would mean asking a volunteer to let a transcription tool read their whole
  Drive. The token lives in memory for the tab, never in storage, and there is a
  **Sign out of Google** button on the review screen for shared laptops. The
  whole feature is off unless a build is configured with a client ID: with none,
  no button is drawn and nothing is fetched from Google at all, not even the
  scripts. Setup is in [docs/google-drive.md](docs/google-drive.md); the file a
  volunteer picks arrives at `processFile` as an ordinary `File`, so from that
  point there is one reading path and it is the measured one.
- **Data Cards is a destination in the iOS share sheet.** Share a scan from
  Files, Mail, Drive or a scanner app and the app is in the row of icons rather
  than in the list under it; the PDF is waiting on the capture screen the next
  time the app is opened. The extension only carries the file across an App
  Group — it does not read the scan, because an extension gets a fraction of the
  app's memory and the reading pipeline is a WKWebView. The drawer it crosses
  through is empty between the share and the read, and anything the app never
  came back for is thrown away after a week. The scan still never leaves the
  phone.
- **`scripts/export-workbook.mjs`** — a scan all the way to a filled spreadsheet
  without a browser. The other instruments stop at the readings; this one writes
  the file, which is the step the totals bug below hid in. It reports what the
  sheet is made of: for the 58-card test scan, 453 values of which 146 are
  placeholders and 158 were never shown to anyone.
- **`docs/sample-export.xlsx`** — a filled sheet from a cleanup that never
  happened, generated with `--sample`. The one workbook here that carries
  nobody's data, so it can be committed and opened by anyone deciding whether
  this tool is worth using. A test checks every total in it against the row it
  sums, so it cannot go quietly stale.

### Fixed

- **A printed line or a pen line down the column is no longer exported as 1.** The reader
  already recognised these and capped them so a person would see them, but under the apps'
  least-sure-20% rule a capped reading can still go in unseen: across the 28 scans 14 of 22 went
  into the spreadsheet as 1, where the chapter's sheet has 0 for 21 of the 22. With nothing in
  the tally strip beside it, such a box is now left blank. Numbers taken as read that disagree
  with the typed sheets fall from 1,179 to 1,162.

- **Volunteers are no longer shown empty boxes and dashes as "nothing read: type it".** Two
  thirds of what the apps showed were boxes the digit reader found nothing in, and by eye nearly
  all of them are empty or hold a dash, the volunteer's mark for none. A box the reader found
  nothing in, holding nothing taller than a dash, is now left blank like any box nobody wrote in,
  or offered as a tally where the strip beside it is marked. A tally strip holding nothing taller
  than a crease, a tear or the printed ruling no longer counts as marked either. Across the 28
  scans the apps show 1,404 boxes instead of 1,611, and 1,126 of them are real readings to check
  instead of 599. On 5 scans no real reading used to be shown at all; now 1. Numbers taken as read
  that disagree with the typed sheets fall from 1,433 to 1,179. Of the 106 boxes no longer offered where a sheet has
  a number, all but one are a dash or empty by eye. The 144 read to set the line are in
  `eye-labels/placeholders.json`.

- **"|||" in the box beside a "3" in the strip is now read as 3, not 111.** Where a volunteer
  wrote the number in the tally strip and drew the strokes in the TOTAL box, the box read as 11
  or 111. The number in the strip is now read too. Where it agrees with the count of strokes in
  the box, the box is taken as read; where the box cannot be counted but the strip reads clearly,
  the strip's number is shown for checking. Measured on the apps' pixels over the 28 scans: 9
  boxes change, all on Imperial Beach 3.15, all right by eye and by the typed sheet, and no box
  goes wrong. Seen in both apps' exports: card 6 Plastic Straws is 3 and card 10 Plastic Bottle
  Caps is 4, where both used to say 11 and 111.

- **The Training sheet only holds boxes a person actually looked at.** It used to take every
  box on the review list, so a volunteer who went straight to "Make the spreadsheet" sent the
  reader's own unchecked guesses as "confirmed" labels. Each app now notes a box once its picture
  is on the review screen, and only those boxes go in. Checked by exporting from both apps on
  Seaport 6.13 after opening two boxes: both sheets hold the same three boxes, with identical
  pictures, where before they held seven. `scripts/app-check/` takes `EXPORT=1` to make the
  spreadsheet at the end of a check and copy it out.

- **The totals column read 0 on a phone.** Column B holds `SUM(Cn:BZn)` and, in
  the blank template, a cached `<v>0</v>` from when it was saved. Desktop Excel
  recalculates on open — `fullCalcOnLoad` was already set for exactly this — but
  every reader that does not calculate shows the cached number instead: Quick
  Look, the iOS Files preview, and the preview inside a share sheet. So a
  spreadsheet exported and opened on the phone showed 0 down the whole totals
  column beside columns full of counts. Reported from a phone, which is where
  the tool is now used.

  The export now computes each item's total from the values it is writing and
  puts it in the formula's cache, so a reader that does not calculate shows the
  right figure and Excel still recomputes to the same one. `patchFormulaCache`
  in sheet-patch.ts preserves the formula element byte for byte — shared
  formulas carry an `si` index and only the first cell of a group holds the
  text, so rebuilding one is the corruption `assertNeverWritesFormulaColumn`
  exists to prevent. Mirrored in `scripts/validate_xlsx.py`, which now runs 29
  checks against the chapter's real template, and covered by six tests.

### Changed

- **The app's chrome is Liquid Glass on iOS 26.** The layer that floats above
  the content — the pinned actions, the nav buttons, the keypad and its display,
  the finish badge, and the small grouping panels — is drawn in glass on iOS 26
  and is exactly what it was on everything older; every call is behind an
  availability check with the previous control as its fallback. The content
  itself is deliberately not glass, and the cell crops least of all: a
  photograph of pencil on paper is what the reviewer types from, and it must not
  be refracted or dimmed. Nothing about reading, prefilling or exporting
  changes.

- **Every box now arrives with a number in it, including the ones nothing was
  read in.** On the chapter owner's instruction, third time asked: where both
  readers decline, `prefillFor` puts in a placeholder of 1 at confidence 0,
  source `placeholder`, tagged "nothing read: type it" in front of the reviewer.
  That is 146, 164 and 57 cells per scan on the three measured scans. 1 rather
  than 0 because a cell only reaches a reviewer when the shape test says
  somebody wrote in it, so 0 would contradict the one thing known about it.

  **A placeholder is a number the image did not produce.** It is exported as a
  machine value with confidence 0, which is the chapter's only way to find one
  afterwards, and it is never auto-accepted — 0 is as far below the threshold as
  a value gets, so every placeholder is in front of a person. Any left untouched
  reach the spreadsheet as invented counts, and now feed the column B totals
  above.

- **Two readings the readers used to throw away are now offered as guesses**, on
  the chapter owner's instruction that every box arrive filled in. Readings
  offered per scan go from 278 to 307, 452 to 468, and 380 to 393; both are
  worth far too little to clear auto-accept, so every one is put in front of a
  person.
  - A tally strip the counter refused **after** finding strokes -- not parallel,
    unexplained ink, ragged groups -- is counted as strokes plus crossbars at
    0.1. `salvageCount` in tally.ts. Two declines are not salvaged: anything
    with no strokes at all, where there is nothing to count, and "ink continues
    past the row", where the count belongs to a different debris item and a
    reviewer looking at the picture could not tell.
  - A TOTAL box that segments into more than three pieces used to be refused;
    it is now read as the three tallest, left to right, capped at 0.3. Rare --
    2 cells of 450 on 1.18 Imperial, none on the 58-card scan.
  - **What is still blank cannot be guessed at**: 146, 164 and 57 cells per scan
    where the box holds ink but nothing digit-shaped segments out of it, or the
    strip has no strokes. Filling those means inventing a number, which is a
    different thing from reading one wrongly.

- **Most cells are no longer shown to anyone.** On the chapter owner's
  instruction, a reading of 0.75 confidence or better is taken as the answer
  and its cell is dropped from the review list — there is no control anywhere
  in either front end that will show it. Measured with the new
  `scripts/autoaccept-coverage.mjs` over the three scans the pre-fill gate was
  set on, this is 158 of 453, 379 of 632 and 296 of 450 cells. The threshold is
  `AUTO_ACCEPT` in `src/lib/prefill.ts`; above 1 turns it off.

  What it hides is almost entirely the digit reader working alone — 149 of
  those 158, 373 of the 379, 293 of the 296 — because agreement between the two
  readers needs the tally counter to have answered the same cell and it answers
  11, 7 and 3 of them. That reader is right 86% of the time where it is most
  confident, so on the order of 25, 60 and 47 values per scan now reach the
  spreadsheet wrong and unseen. They are still exported as `recognized` with
  their confidence rather than as `human`, which is the only remaining way to
  find them, and it is an after-the-fact one.
- **`PREFILL_GATE` is 0.** Every reading either reader offers goes into a box,
  including the midpoint taken when the two disagree, which was previously kept
  out by the gate's floor and is right under a quarter of the time. Those are
  still always shown: 0.17 is well below the auto-accept threshold, which is
  where the floor now lives.
- The desktop tool and the iOS app take the same cells off the same list, from
  the same constant — the engine now reports `autoAccepted` per cell rather
  than leaving each front end to compare confidences for itself.

### Added

- **Tally — an iOS app, and the interface the phone now shows.** Eight screens
  in SwiftUI, built from the design handoff in
  `design_handoff_mobile_companion`: pick up a draft, the event's header
  fields, choose a scan, watch it read, look at a page it refused, check one
  cell at a time on a thumb-sized keypad, see everything typed, and make the
  spreadsheet. It replaces the WKWebView that used to show the desktop tool
  inside the app.
- **Photographing the cards, as its own button.** Capture goes through
  VisionKit's document scanner, which rectifies the page's perspective before
  the image reaches the pipeline — which is what answers the keystoning
  objection that kept image input out of the app until now. The captured pages
  are bound into a PDF laid out so that rasterizing at 200 DPI returns exactly
  the pixels the camera captured. Choosing a scanned PDF is the second button
  and is unchanged. `NSCameraUsageDescription` is back; the photo-library key
  is still deliberately absent. **The resolution a real card lands at is still
  unmeasured**, and the screen says the scanner is the surer route.
- **The reading pipeline runs headless, and is unchanged.** `src/engine.ts`
  builds as a second entry point (`engine.html`) with no interface attached,
  and SwiftUI drives it over a small JSON bridge. There is no Swift port of
  registration, tally counting or digit recognition, and there should never
  be one: every figure in HANDOFF.md was measured against the TypeScript, and
  a second implementation would be a second set of numbers to keep in step.
  A fix to the reading is still a change to `src/` followed by
  `ios/sync-web.sh`.
- **The implementation.** A browser-only tool: drop a scanned PDF, check each
  cell against a picture of it, download the chapter's spreadsheet. No server,
  no account, no API key; the scan never leaves the machine.
- Page alignment that generalizes across chapters' scanners — 1,606 pages, 28
  scans, 10 beaches, nothing refused — verified against the card's printed
  section banners, so a page that will not line up is surfaced rather than
  read from the wrong place.
- Handwriting detection by shape rather than ink volume, which is what makes
  the review list short enough to work through: 730 cells to 453 on a 58-card
  event, with every written value kept.
- Typed values are saved as you go and offered back if the tab closes.
- A digit recognizer, measured and deliberately **not** switched on: 64% per
  digit and 83.5% precision where it is most confident, against the ~99% a
  pre-filled box needs before it stops being a liability. See `HANDOFF.md`.
- **Tally marks are counted, and the count is pre-filled into the box for you to
  check.** It reads a run of pencil strokes geometrically rather than as
  handwriting, which is why it works where digit recognition does not. Every
  cell it would fill was rendered and counted by eye — 46 of them, across every
  scan the chapter has — and it is right on 40 of the 42 it fills. Each one is
  tagged *counted: check it* in the list and recorded as a machine reading in
  the exported audit column, so a number nobody checked can always be told from
  one a person typed. It is a small share of the work: five boxes of 453 on a
  58-card event, because only the cells with tally marks and no written total
  can be read this way. See `HANDOFF.md` for the measurement.
- CI job for the browser tool: typecheck, tests, and a build that fails if
  anything data-shaped reaches the bundle.
- The front page says what the tool does **not** do — you still type the
  numbers — so a first-time reviewer is not waiting for handwriting to be read.
- Contribution guide, code of conduct, and security/privacy policy.
- Issue and pull request templates.
- Continuous integration: ruff lint and format checks, pytest, shellcheck.
- Pre-commit hooks, including a check that blocks committing volunteer data.
- Dependabot for pip and GitHub Actions updates.
- Branch protection runbook at `docs/repo-setup.md`.

### Changed

- `PREFILL_GATE` and the "check it" tag moved out of `src/main.ts` into
  `src/lib/prefill.ts`. Two front ends now decide the same thing about the
  same cell, and the whole argument is about one number; two copies of it is
  exactly the drift this repository keeps warning about. Behaviour on the web
  is unchanged.

### Fixed

- Nothing verified that a number typed against one volunteer's card came back
  out of the downloaded spreadsheet in that volunteer's column. Every export
  check asserted the writer had produced a particular string, which cannot catch
  a value landing one column across — a failure that looks like ordinary data
  and that nothing downstream could detect. Both halves are now pinned: in CI,
  every one of the 83 items across five cards read back with an independent
  parser, and by hand, 61 values typed into the running app on a real scan and
  found in the right cell of the real download.
- The built bundle could not start: it requested the cell maps from a path
  `publicDir` does not produce, so the tool worked under the dev server and
  404ed for anyone who ran `npm run build`.
- Builds no longer carry 7.5MB of calibration debug renders, and the dev
  server's dependency cache is no longer tracked. Bundle: 16MB to 6.1MB.
- The volunteer head count is optional. It appears on the leader's card and
  often on no other, so requiring it blocked exports over a number that was
  never written down.
- The CI guard for Python tests looked for `tests/**/*.py`, a git pathspec that
  skips `tests/test_foo.py`, so a Python suite added in the conventional place
  would have been silently skipped.

### Changed

- Pinned the pre-commit ruff hook to v0.16.2 so it matches the ruff version CI installs.

[Unreleased]: https://github.com/surfrider-SD-BSA/surfrider-datacard-automation/commits/main
