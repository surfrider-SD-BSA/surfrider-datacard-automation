# Tally — the iOS app

The data-card tool on the phone that is already at the cleanup. Eight screens in
SwiftUI, over the same reading pipeline the browser tool runs.

**Picking this up? Start with [HANDOFF.md](HANDOFF.md)** — what is proven, what is
assumed, the settings and what they are measured to be worth, the three places the
design was deliberately not followed, and the traps. This file is how to build and
sign it; that one is why it is the way it is.

## What is native and what is not

**The interface is native. The reading is not, and should never be.**

Registration, tally counting and digit recognition are measured in `HANDOFF.md`
against the TypeScript in `src/`, on 1,606 pages. A Swift port would be a second
implementation to keep in step with a set of figures that took months to
establish, and the first time the two drifted nobody would know which one the
numbers described. So the pipeline runs unchanged, in a WKWebView with no
interface attached:

| Piece | Where it lives |
| --- | --- |
| The eight screens, navigation, keypad, drafts | `SurfriderDataCards/Tally/` |
| The bridge to the pipeline | `Tally/Engine.swift` ⇄ `src/engine.ts` |
| Rasterizing, registration, cells, marks, digits, xlsx | `src/lib/`, untouched |

**A fix to the reading is a change to `src/`, followed by `ios/sync-web.sh`. It
is never a change to anything under `Tally/`.**

The design the screens come from is `design_handoff_mobile_companion` in the
Claude Design project, recreated with the platform's own conventions --
`NavigationStack`, system controls, SF Symbols in place of Phosphor -- rather
than by porting the prototype's markup. Its tokens are transcribed once, in
`Tally/Theme.swift`, and nothing else writes a colour literal.

## The bridge

`engine.html` is a second Vite entry point: `src/engine.ts` with an empty body.
Swift calls `window.tally.dispatch(json)` and every answer comes back through
`webkit.messageHandlers.tally`, because `evaluateJavaScript` cannot return a
promise. Five methods: `open`, `process`, `crop`, `export`, `reset`.

Two things deliberately do not cross the bridge.

**Page images.** A letter page at 200 DPI is 3.7MB of grayscale and a 116-page
scan is 430MB of them. They are cut into row crops in the page and dropped, and
Swift asks for one cell picture at a time by card and row.

**The scan.** It goes the other way, as a resource rather than a string:
`WebAssetSchemeHandler` stages the file under a one-shot token and the page
fetches `/__inbox/<token>`. Base64 through `evaluateJavaScript` would be the
whole scan as a JavaScript string literal, parsed by JavaScriptCore, on a phone.

## The handwriting readers

The one part of the reading that is not JavaScript: a model (GLM-OCR) with ten
small add-ons trained on the chapter's cards, 1.8 GB in all, run by
`CardReader/`. Swift only runs them (`Tally/HandReaders.swift`). The pictures they look at come from `src/lib/reader-pictures.ts` and what their answers come to, and
who looks at which box, from `src/lib/reader-rules.ts`; both give the same bytes
and the same answers as the Python the readers were scored with. The engine's
methods for it are `handStart`, `handPictures`, `handReads`, `handUnsettled`, `handLast` and
`handFinish`.

They run on the Neural Engine, which is faster than the graphics chip and does not
heat the phone (`CardReader/Sources/CardReader/Eyes.swift`, files from `make-eyes.py`).
The first time after the app is installed or updated iOS makes those files ready for
its chip. That takes about five minutes, is begun when the app opens, and needs room:
with less than 5 GB free it is not tried. Then, on iOS 17, or should it fail, the
graphics chip does the reading (Apple's MLX), and the answers are as good. It also
reads the few large pictures the Neural Engine does not take.

They need the "increased memory limit" entitlement, about 3.3 GB of memory free, and
their files (`SurfriderDataCards/readers/README.md`). Without the files or the memory
the app reads with the older readers. They stop while the app is not on the screen,
because iOS closes an app that uses the graphics chip in the background. None of it
runs in the simulator: `HAND=1 scripts/app-check/ios.sh` has the Mac read.

## What the shell still adds

**Its own origin.** The page fetches the reference card, the cell maps and the
1.4MB digit model with `fetch()`. WKWebView refuses cross-origin fetches from
`file://`, so all of them fail and the app opens to a tool that cannot read
anything. `WebAssetSchemeHandler` serves the bundle under a `cleanup://` scheme,
which is treated as a proper origin, and the page runs unchanged.

Watch the MIME types there. `pdf.worker.min.mjs` served as anything but a
JavaScript type is rejected by the module loader, and the app then hangs while
reading with nothing in the console, because the failure is inside a worker
nobody is watching.

**Getting the spreadsheet out.** The engine hands back workbook bytes, Swift
writes them to a temp file, and the share sheet takes it from there -- Files,
AirDrop, Mail -- which is how a file leaves an app on iOS anyway. The old
`<a download>` interception is gone with the web interface it belonged to.

## Two ways in: the camera, and a scan

Screen 3 offers both, as two separate buttons, because they are two different
jobs: photographing the cards at the cleanup, and picking up a PDF somebody made
on the chapter's scanner.

**The camera came back on 22 August 2026, and how it came back is the point.**
Image input had been removed earlier, along with `NSCameraUsageDescription`, on
an objection that was correct: a photograph held at an angle keystones, and
registration corrects rotation and scale but not that. What answers it is that
capture does not go through a camera. `VNDocumentCameraViewController` finds the
page's four corners and **rectifies the perspective** before the image is handed
over, so the pipeline receives a flat page. See `Tally/DocumentScanner.swift`.

The captured pages are bound into a PDF and fed to the same `read(pdf:)` the
picker uses. A PDF rather than a new engine entry point on purpose: everything
downstream is measured on 1,606 pages of exactly that input. `CapturedPages.pdf`
lays each page out at `pixels * 72/200` points, so that rasterizing at 200 DPI
returns precisely the pixels the camera captured rather than a resampling of
them -- get that wrong and the resolution this path exists to preserve is thrown
away on the way in.

`NSPhotoLibraryUsageDescription` is still deliberately absent. Nothing reads the
library or writes to it.

**What is still unmeasured is resolution**, and it is the one number that
decides whether this is worth having. The pipeline expects 200 DPI on the card's
short edge; whether a handheld capture clears that in beach light has never been
tested on a real card, and the design handoff calls it "the biggest open risk in
the whole concept". **Measure it on a real card before telling a chapter to rely
on it.**

**It is an ordinary button in every build.** From 1 September to 18 October
2026 it was in `BETA=1` TestFlight builds only. On 18 October it came back for
every build, App Store included, without the BETA tag, and Info.plist carries
NSCameraUsageDescription. `Camera.offered`, at the top of
`Tally/Screens/CaptureScreen.swift`, still hides the button if that key is ever
missing (iOS kills the app otherwise). Each photo is laid out 8.5 in wide at
200 DPI so it reaches registration at the scanner's scale; before that fix every
photographed page was refused.

## Our own scanner

`Tally/Scanner` is the camera the capture screen opens first. Apple's document
camera stops every 24 pages, so ours exists for no limit, hands-free capture and
warnings while there is still time to act on them. It answers the keystone
objection the same way Apple's does: Vision finds the four corners and Core
Image pulls the page square, then `CapturedPages.pdf` lays it out as for Apple's
camera. Pages are on disk from the moment they are taken, and survive the app
being closed, until they have become a PDF.

**Apple's camera stays as the backup** ("Use Apple's camera instead", and it is
still what "add cards" and "retake page" open) until the same real cards have
been read through both and ours is at least as accurate.

What is checked while scanning, and what is not. Position comes from the corners
alone: `ruleOverlap` and the banner check need a page fitted to the template
inside the JavaScript engine, which has no one-page entry point, and a page that
does not fit takes every retry before it is refused. Those still run when the
pages are read, and a refused page still gets its retake. Blur, page change and
front/back use thresholds set from the printed blanks in `assets/reference`;
they have never seen a real photograph.

The simulator has no camera, so it runs on a drawn card. `DataCardsTests` runs
the logic and pushes the printed blanks through the flatten step, with no app
or camera:

```
xcodebuild test -project SurfriderDataCards.xcodeproj -scheme DataCardsTests \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=27.0'
```

## The share sheet

**Data Cards is a destination in the iOS share sheet.** Share a scan from Files,
Mail, Drive, or a scanner app, and the app is in the row of icons; the extension
copies the PDF across and it is waiting on screen 3 the next time the app is
opened.

There are two separate mechanisms here and they are easy to confuse:

- **The document type** in `Info.plist` (`CFBundleDocumentTypes`) is what puts
  *"Copy to Data Cards"* in the **list below** the icon row, and what handles
  *Open in* from apps that offer it. It has been there since the beginning and is
  unchanged. It only works for apps that hand over a real file, and the list is
  where things go to be scrolled past.
- **The share extension** (`SurfriderDataCards/Share/`) is what puts the app in
  the **icon row itself**. That is the whole reason it exists.

**It does not read the scan.** An extension is given a fraction of the app's
memory and is killed without ceremony when it exceeds it, and the pipeline in
`Engine.swift` is a WKWebView holding the reference card, the cell maps and the
digit model. So the extension copies one PDF and says so; `read(pdf:)` runs in
the app, from screen 3, exactly as it does for a file chosen from the picker.

**One PDF, and only a PDF.** `NSExtensionActivationRule` is a predicate rather
than the usual `…SupportsFileWithMaxCount` dictionary, because that dictionary
form offers this app for every file type on the phone and then says *"that is not
a PDF"* after the tap has been spent. A cleanup is one PDF, front and back in
card order, and the rule says exactly that.

### How the file crosses

An extension is a separate process with a separate container, so an App Group is
the only supported way across. `Shared/SharedInbox.swift` is the whole of it:
the extension writes a copy into `Inbox/` in the group container, and the app
moves it out and deletes the original the next time it becomes active
(`TallyModel.takeShared`, called from `RootView`). **The drawer is empty between
the share and the read**, and `sweep` throws away anything a week old, because a
shared container that quietly accumulated old cleanups would break the second
half of the promise every screen makes.

The group identifier is written in exactly one place — `APP_GROUP_ID` in the
project's build settings, which is `group.$(APP_BUNDLE_ID)`. Both `Info.plist`
files carry it into the bundle as `AppGroupIdentifier` and both `.entitlements`
files expand it. Do not type it anywhere else: two halves pointed at different
drawers fails silently and looks exactly like the share doing nothing.

`datacards://inbox` is the extension's attempt to bring the app forward after it
has written the file. It is only ever a nudge — `NSExtensionContext.open` is
documented for Today extensions and may simply report failure from here, and the
responder-chain trick around that is the kind of thing that passes review until
it does not. The scan arrives either way; without it the volunteer opens the app
themselves, which is one tap.

### What this costs at signing time

The app is now **two bundles**, `$(APP_BUNDLE_ID)` and `$(APP_BUNDLE_ID).Share`,
and both need the **App Groups** capability on `group.$(APP_BUNDLE_ID)`.
`testflight.sh` passes `-allowProvisioningUpdates`, which creates the second App
ID and the group on the first run; without it the archive fails at signing with
a missing-entitlement error that does not mention capabilities.

It also passes `APP_BUNDLE_ID=` rather than `PRODUCT_BUNDLE_IDENTIFIER=`. A
setting given on the `xcodebuild` command line applies to *every* target, and
handing the app and its extension the same identifier produces an archive App
Store Connect rejects.

**On an unsigned simulator build the App Group is not there** — entitlements are
not applied when `CODE_SIGNING_ALLOWED=NO`, so `SharedInbox.directory` is nil and
the extension says so rather than failing quietly. That is the ordinary state of
the build command below, and it is why the drawer does nothing there.

A team is not needed to exercise it, though. Signing the simulator build ad hoc
is enough — the simulator does not check the entitlement against a provisioning
profile, so the group container exists:

```sh
xcodebuild -project ios/SurfriderDataCards.xcodeproj -scheme "Data Cards" \
  -sdk iphonesimulator -derivedDataPath ios/build-adhoc \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="-" build
xcrun simctl install booted "ios/build-adhoc/Build/Products/Debug-iphonesimulator/Data Cards.app"
xcrun simctl get_app_container booted "$APP_ID" "group.$APP_ID"  # APP_ID from ios/Private.xcconfig
```

The last line prints the drawer. Dropping a file into its `Inbox/` named
`<uuid>__scan.pdf` — which is exactly what `SharedInbox.deposit` writes — and
launching or foregrounding the app is the whole of the app's half of the
hand-off, without going near the share sheet. `pluginkit -m -p
com.apple.share-services` inside `simctl spawn booted` is how to check the
extension registered at all.

## Choosing a scan out of Drive

**Choose from Drive**, under the PDF picker on screen 3. Google's consent screen,
the picker on the chapter's shared folder, then a download with a progress bar
into the same `read(pdf:)` the document picker feeds. It is **off unless the
build was configured**, and a build without a Google project makes no network
call at all — which is the default, and is what the App Store encryption note in
`Info.plist` now turns on.

Three pieces, and the middle one is the surprising one:

- **Sign-in is native.** PKCE through `ASWebAuthenticationSession`, against an
  iOS OAuth client — which has no client secret, because a secret shipped in an
  app is not a secret. No refresh token is asked for, and the access token lives
  in memory until the app quits: no Keychain, no file. `Drive/DriveAuth.swift`.
- **The picker is a web page.** `drive.file` grants access to files a person
  picks *in Google's Picker*; the Picker is JavaScript with no native iOS
  counterpart and runs only on an origin registered with Google, which a web
  view's own origin cannot be. So `docs/ios-picker.html` is served from this
  project's GitHub Pages site and loaded into a `WKWebView`. A token goes in
  through the URL fragment — never a query string, which would put it in an
  access log — and a file id comes back through one message handler with a
  three-word vocabulary. The page never sees a card. `Drive/DrivePicker.swift`.
- **The download is native.** Streamed by `URLSession` to a temp file, so a
  300-page scan on cellular shows a bar that moves. `Drive/DriveDownload.swift`.

**Why not `drive.readonly`.** It would have made the picker unnecessary — the app
could list the folder itself with a native view and no web page anywhere. It
would also mean asking a volunteer at a beach cleanup to grant a transcription
tool read access to their entire Drive. `src/lib/drive.ts` refuses that trade for
the browser; this refuses it for the same reason, and the web page is what that
refusal costs.

**Why not the Files app.** `UIDocumentPickerViewController` already reaches Drive
when the Drive app is installed, and *Choose a scanned PDF* has always been able
to open a scan that way. It is a good path and it is not this one: it needs the
Drive app on the phone, it opens Apple's browser rather than the chapter's
folder, and it cannot be pointed at the shared folder. Both are offered.

Setup — the iOS OAuth client, the API key, and how the settings get into a build
without being committed — is `docs/google-drive-ios.md`.

## Building it

```sh
./ios/sync-web.sh                 # rebuild dist/ and copy it into the app
open ios/SurfriderDataCards.xcodeproj
```

`ios/SurfriderDataCards/web/` is generated and gitignored. The project will not
build until `sync-web.sh` has been run at least once, and it should be run again
after any change to `src/` — an app built against a stale bundle looks like a
reading regression and is not one.

`sync-web.sh` also writes `web/version.json`, the "Version #73" at the foot of the
first screen: `#` and the newest pull request in the code being built, worked out
by `scripts/app-version.sh` from the git history. Nothing needs bumping by hand; a
build made without the sync step shows no version rather than a wrong one.

From the command line:

```sh
xcodebuild -project ios/SurfriderDataCards.xcodeproj -scheme "Data Cards" \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

This needs the iOS platform installed, which a stock Xcode does not include:

```sh
xcodebuild -downloadPlatform iOS
```

## Checking a change in the app

A change to the reading is measured offline, but it reaches a volunteer through
these screens, so it is checked on them too. One command reads a scan in the app
on a simulator and reports what the review screen says about the boxes named:

```sh
scripts/app-check/ios.sh scans/6.13.25_Seaport-Village_CH54.pdf \
  "4|Cigarette Butts" "4|Plastic Straws" "4|Plastic Cutlery"
```

```
row C4 Cigarette Butts: C4, Cigarette Butts, Common & Priority Items, 4
review C4 Cigarette Butts: [... "Cell 8 of 28", "Card 4 → column F", "Cigarette Butts",
  "Common & Priority Items", "counted: check it", ..., "4", "Next"]
```

Each target is a card and an item as the "All cards" list shows them, one per
argument -- plus the section for the six "Other" rows, which share a name:
`"2|Other (do not write in the item name, just a number)|Glass"`.
`scripts/app-check/targets.py` checks every target against the card's items
before anything is built, so a typo fails at once. The log and a screenshot of
each box go to `out/app-check/ios-<scan>/`. A box that is not on the review list
-- taken as read, or never offered -- comes back NOT ON THE LIST, which is an
answer rather than a failure; a failed UI test, or a scan the app refuses, ends
the run with an error.

It is an XCUITest, which is why it needs neither the `sudo xcode-select` switch
the Claude Code simulator tools want nor anything in the app's own project.
`scripts/app-check/ios_harness.py` writes a copy of the project with one UI-test
target added into the gitignored `ios/build-uitest/`; `sync-web.sh` runs first,
so what is checked is this checkout's `src/`; and the scan reaches the app the way
the share extension leaves one, in the App Group drawer. It reads on a simulator
of its own, "App Check" (an iPhone 17 on iOS 27.0), made the first time and
kept, because other sessions on the same Mac boot and shut down simulators of
their own. The Android counterpart is `scripts/app-check/android.py`.


## The private settings file

The app ID and Apple team are not in the repository. They live in the gitignored
`ios/Private.xcconfig`:

```
APP_BUNDLE_ID = <app id>
DEVELOPMENT_TEAM = <team id>
```

Without it the app still builds for the simulator, under the placeholder ID in
`Drive.xcconfig`. A real iPhone or TestFlight build needs it, and the ID must stay
exactly the same or the build becomes a new app. A git worktree uses the main
checkout's copy.

## Getting it onto a phone

There are two routes and they are not the same amount of work.

### The 7-day route, today, free

Xcode will sign an app with a plain Apple ID and install it on a device plugged
into this Mac. It expires after seven days and has to be reinstalled, which is
fine for looking at it and useless for a volunteer at a cleanup.

Open `ios/SurfriderDataCards.xcodeproj`, select the target, Signing &
Capabilities, add your Apple ID under Team, plug in the phone and press Run.

This has been done: a personal team signs `<app id>`, and the app
installs and launches on a physical iPhone. The same thing from the command line,
with the phone plugged in, unlocked and trusted:

```sh
xcrun devicectl list devices          # copy the connected phone's identifier

./ios/sync-web.sh
xcodebuild -project ios/SurfriderDataCards.xcodeproj -scheme "Data Cards" \
  -destination 'id=PUT-DEVICE-ID-HERE' \
  -allowProvisioningUpdates -derivedDataPath ios/build build
xcrun devicectl device install app --device PUT-DEVICE-ID-HERE \
  "ios/build/Build/Products/Debug-iphoneos/Data Cards.app"
```

A phone that has never had a development build on it also needs Developer Mode
turned on under Settings -> Privacy & Security, and the certificate trusted under
Settings -> General -> VPN & Device Management.

### TestFlight

`ios/testflight.sh` does the whole build and upload.

**This is set up and in use.** The chapter has an Apple Developer Program
membership, an `Apple Distribution` certificate on team `<team id>`, and an app
record — *Data Cards*, Apple ID `<app record id>`, bundle
`<app id>`. Builds archive, sign, upload and reach
testers; there is an external group with a public link, and volunteers have
installed from it. The paragraph that used to stand here said none of that was
possible, which was true when it was written in August and stopped being true on
5 September 2026.

**One piece is still missing: the App Store Connect API key.** Without it
`testflight.sh` stops at its own first line, because `ASC_KEY_ID` and
`ASC_ISSUER_ID` are required. Until somebody generates one, the way a build has
actually been getting to TestFlight is Xcode's Organizer — archive with
`xcodebuild`, then Distribute App → App Store Connect → Upload, which signs in
with the Xcode account rather than a key. **Choose App Store Connect, not
TestFlight Internal Only**: Xcode remembers the last method used, and a build
uploaded as Internal Only is stamped `Internal` and can never be given to an
external tester.

What you have to do once, with what is already done marked:

1. ~~**Apple Developer Program membership**, $99/year.~~ **Done.** TestFlight is
   not available on a free account.
2. ~~**Pick a bundle identifier you own** and register an App ID for it.~~
   **Done**, as `<app id>`. It is still a personal
   identifier rather than one the chapter controls, and moving it later means a
   new app record and a new install for every tester, not an update.
3. ~~**Create the app record** in App Store Connect with that bundle ID.~~
   **Done** — Apple ID `<app record id>`.
4. **Generate an App Store Connect API key** with the App Manager role, and put
   the `AuthKey_XXXXXXXX.p8` in `~/.appstoreconnect/private_keys/`. Do not
   commit it. Nothing in this repository should ever contain it. **This is the
   one still outstanding**, and it is what stands between here and
   `./ios/testflight.sh` doing the upload instead of a person clicking through
   Organizer.

Then:

```sh
export TEAM_ID=ABCDE12345
export BUNDLE_ID=org.yourdomain.datacards
export ASC_KEY_ID=XXXXXXXXXX
export ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
./ios/testflight.sh
```

The script refreshes the web bundle, archives, exports a signed `.ipa`,
validates it, and uploads. Build numbers come from the clock, because App Store
Connect refuses a `CFBundleVersion` it has already seen rather than replacing
it.

**Internal testers** -- up to 100 people on your team -- get the build as soon
as it finishes processing, with no review. **External testers** need Beta App
Review first, which is a day or so and does look at the app.

## What has NOT been done

- **The SwiftUI app compiles clean** against the iOS Simulator SDK, with no
  warnings. The bridge protocol is verified from the other end: `open` loads
  the reference card, the cell maps and the digit model, and success, failure
  and unknown-method replies all come back correctly addressed.
- **Reading a card INSIDE the app has not been exercised.** Doing that means
  driving the file picker, which nothing here automates. So the PDF path is
  proven on the web side -- and through `scripts/run-shipping-path.mjs`, which
  runs real pages through the shipping modules offline -- and assumed here.
  **Load a card as the first thing you do**, and if it hangs while reading with
  nothing in the console, the MIME type note above is where to look.
- **No screen has been seen on a device.** The layout is transcribed from the
  handoff's measurements rather than checked against a running app, so expect
  to nudge spacing. The values to nudge are all in `Tally/Theme.swift`.
- ~~**Development signing only.**~~ **No longer true.** Distribution signing
  works, and builds are on TestFlight: `1788893453` is live to an external group
  with a public link. The seven-day free-team route described above still exists
  and is still the quickest way onto a plugged-in phone, but it is a fallback
  now rather than the only road. The identifier is still personal rather than
  the chapter's — see item 2 above.
- **No custom launch screen.** `UILaunchScreen` is an empty dict, which takes the
  system default. There is an app icon, generated by `ios/make-icon.mjs`.
- **Nothing measured on phone photographs.** Capture is built and rectifies
  perspective, but no one has checked what DPI a real card actually lands at.
  See "Two ways in" above. The thing to do about it is a measurement, not a
  feature.
- **Nothing in the app has been exercised end to end.** It builds, signs,
  installs and launches on a physical iPhone. Reading a card INSIDE the app --
  from either input -- has not been driven by anything automated, so the
  pipeline is proven on the web side and assumed here. **Load a card as the
  first thing you do.** If it hangs on "Reading the cards" with the bar at
  zero, the MIME-type note above is where to look.
