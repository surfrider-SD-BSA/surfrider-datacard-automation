//
//  The handwriting readers: one model (GLM-OCR) with ten small add-ons
//  trained on the chapter's cards, run on the phone with MLX (ios/CardReader).
//
//  Swift only runs them. Which picture each one looks at is made by the engine
//  (src/lib/reader-pictures.ts), and what their answers come to, and which
//  boxes a person looks at, is decided there too (src/lib/reader-rules.ts):
//  both are held to the test code the readers were scored with.
//
//  The files (1.8 GB) are not in git. ios/pack-readers.py puts them in
//  readers/glm; without them, or on a phone without the memory, the app reads
//  as it did before.
//

import CardReader
import Foundation
import UIKit

enum HandReaders {
    /// One reader's pass over the boxes.
    struct Pass: Sendable {
        let reader: String
        /// Which picture it looks at (`PICTURES` in src/engine.ts).
        let picture: String
        /// The add-ons in use and the share of each: an averaged reader is several at once. None: the plain model.
        let addOns: [String: Float]
        /// The longest answer, in the model's word pieces.
        var most = 8
        /// How much of the picture it is shown. The checks are not asked again where they are unsure: their answers are read for what they hint at, sure or not.
        var look = CardReader.Look.unsureAgain
        /// For the graphics chip, whatever the Neural Engine could do.
        var onGraphics = false
    }

    /// The first reads every box, the second every one but the surely empty. Where they agree and are both very sure, no other reader is needed.
    static let first = Pass(reader: "clean2", picture: "row", addOns: ["clean": 0.5, "crowdf": 0.5]), second = Pass(reader: "count", picture: "tallies", addOns: ["count": 1])
    /// Taught on light pencil: looks once more at such boxes, except the surely empty. It changes no number, only whether a person is asked (`askAgain` in src/lib/reader-rules.ts).
    static let again = Pass(reader: "again", picture: "row", addOns: ["newrows": 0.5, "crowdf": 0.5], look: .lightAgain)
    /// Reads the boxes those two do not settle, about one in six.
    static let third = Pass(reader: "full", picture: "row", addOns: ["full": 1])
    /// These read the ones the third does not agree on either, or not surely. They see the whole picture at once: most of these they would have to see again.
    static let rest = [
        Pass(reader: "crowd", picture: "row", addOns: ["crowd": 1], look: .whole),
        Pass(reader: "more", picture: "tallies", addOns: ["more": 1], look: .whole),
        Pass(reader: "marks", picture: "tallies", addOns: ["marks": 1], look: .whole),
        Pass(reader: "hard", picture: "row", addOns: ["hard": 1], look: .whole),
        Pass(reader: "soup", picture: "row", addOns: ["full": 0.5, "hard": 0.5], look: .whole),
    ]
    /// One more of those. Its pictures are too large for the Neural Engine, but without the blank paper most of them fit;
    /// what does not is for the graphics chip, which needs the memory the engine's files are in and so comes last of all.
    /// It is shown no blank paper either: of 185 such pictures 6 were read differently, and the same numbers came out of the test cleanups.
    static let large = Pass(reader: "bigrow", picture: "big", addOns: ["bigrow": 1], look: .ink), largeFaint = Pass(reader: "bigrow", picture: "big", addOns: ["bigrow": 1], look: .faintInk), larger = Pass(reader: "bigrow", picture: "big", addOns: ["bigrow": 1], look: .noPaper, onGraphics: true)
    /// Paper is never left out of the copies: "Foam balls 10+" lost its "+" without it.
    /// It is left out of the tallies, which then nearly all fit the engine's smallest size: on the 3,717 test boxes every number
    /// stayed the same, and 6 mistakes get past a person instead of 7 (1 January 2027).
    /// The tallies counted with the number covered, and what the plain model copies, which is how sums and notes are found.
    /// Which boxes each is for: `checksFor` in src/lib/reader-rules.ts.
    static let tallies = Pass(reader: "tallycount", picture: "hidden", addOns: ["crowd": 1], look: .noPaper)
    /// `plus`: of a box the first two readers settled, only a plus sign in the copy counts.
    static let plus = Pass(reader: "copy", picture: "copy", addOns: [:], most: 24, look: .plusAgain)
    static let copy = Pass(reader: "copy", picture: "copy", addOns: [:], most: 24, look: .noFiller), copyRow = Pass(reader: "copyrow", picture: "copyrow", addOns: [:], most: 48, look: .whole)

    /// Pictures read at a time.
    static let together = 8
    /// From this many boxes on, a reader's add-ons are put into the model itself (`CardReader.use`), which takes as long as
    /// it saves on about ten pictures.
    static let worthFolding = 16

    static let folder = Bundle.main.url(forResource: "readers", withExtension: nil)?.appendingPathComponent("glm")

    /// Whether the app has the add-ons of a pass. Files packed before 1 January 2027 have none for `again`, and a scan does without it.
    static func has(_ pass: Pass) -> Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        guard let folder else { return false }
        return pass.addOns.keys.allSatisfy { FileManager.default.fileExists(atPath: folder.appendingPathComponent($0).path) }
        #endif
    }

    /// The files for the Neural Engine, where the app has them and iOS can use them; without them the graphics chip does everything, and the phone gets hot.
    private static var eyes: URL? {
        guard #available(iOS 18, *), let folder, FileManager.default.fileExists(atPath: folder.appendingPathComponent("eyes-a.mlmodelc").path) else { return nil }
        return folder
    }

    #if !targetEnvironment(simulator)
    /// Those files, once iOS has made them ready for its chip. That takes minutes, but only the first time after the app was
    /// installed or updated, so it is begun when the app opens (CleanupApp) and not when somebody waits for a scan.
    static let engine = Task<URL?, Never>.detached(priority: .utility) {
        guard available, let eyes else { return nil }
        let wasReady = tidy()
        // It takes about 3.5 GB of the phone. A full one is left alone, and the graphics chip does the reading.
        let free = { (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage ?? 0 }, room = free()
        #if READER_TIMING
        let roomNeeded = ProcessInfo.processInfo.environment["ROOM"].flatMap { Int64($0) } ?? Self.roomNeeded
        #endif
        guard wasReady || room > roomNeeded else { noEngine = "\(room / 1_000_000) MB free is too little to get it ready"; return nil }
        do {
            try makeEyesReady(eyes) { step, seconds in
                #if READER_TIMING
                Task { @MainActor in ReaderTiming.note("  \(step) in \(String(format: "%.1f", seconds)) s, heat \(ProcessInfo.processInfo.thermalState.rawValue), on screen \(UIApplication.shared.applicationState == .active)") }
                #endif
                // iOS clears this away when the phone is full, and then all of it is made again: not until nothing is left.
                if seconds > 2, free() < roomLeft { throw ReaderError.message("the phone is too full to get it ready") }
            }
            UserDefaults.standard.set(Bundle.main.bundlePath, forKey: readyKey)
            return eyes
        } catch {
            noEngine = "\(error)"
            #if READER_TIMING
            Task { @MainActor in ReaderTiming.note("  setup failed: \(error)") }
            #endif
            UserDefaults.standard.removeObject(forKey: readyKey)
            _ = tidy()
            return nil
        }
    }
    /// Why the Neural Engine is not used, if it is not.
    nonisolated(unsafe) private(set) static var noEngine: String?
    private static let roomNeeded: Int64 = 5_000_000_000, roomLeft: Int64 = 1_000_000_000, readyKey = "readersReadyFor"

    /// What iOS makes of the files is kept among the app's caches, over a gigabyte. It does not clear away what an app closed in the
    /// middle of it leaves there, as much again each time, nor what was made for the app before an update. Called before
    /// any of it is in use. Says whether this very app has made its files ready before.
    private static func tidy() -> Bool {
        let files = FileManager.default, made = URL.cachesDirectory.appendingPathComponent(Bundle.main.bundleIdentifier ?? "").appendingPathComponent("com.apple.e5rt.e5bundlecache")
        guard UserDefaults.standard.string(forKey: readyKey) == Bundle.main.bundlePath else {
            // An update is put in a new place, and the files' old copies are never looked at again.
            if UserDefaults.standard.string(forKey: startedKey) != Bundle.main.bundlePath { try? files.removeItem(at: made) } else { clear(made) }
            UserDefaults.standard.set(Bundle.main.bundlePath, forKey: startedKey)
            return false
        }
        clear(made)
        return true
    }
    private static let startedKey = "readersStartedFor"

    /// Half-made copies are named so, with the number of the process that was at it.
    private static func clear(_ made: URL) {
        guard let all = FileManager.default.enumerator(at: made, includingPropertiesForKeys: nil) else { return }
        for case let file as URL in all where file.lastPathComponent.contains(".tmp.") {
            all.skipDescendants()
            try? FileManager.default.removeItem(at: file)
        }
    }
    #endif

    /// The most memory a reading was seen to take on an iPhone 16, 3.45 GB, and some to spare.
    private static let memoryNeeded = 3_700_000_000

    /// Whether this phone can run them: the files are in the app and there is room for them in memory.
    static var available: Bool {
        #if targetEnvironment(simulator)
        return standIn != nil
        #else
        guard let folder, FileManager.default.fileExists(atPath: folder.appendingPathComponent("model.safetensors").path) else { return false }
        return os_proc_available_memory() > memoryNeeded
        #endif
    }

    #if targetEnvironment(simulator)
    /// MLX does not run in the simulator. For testing the app there, a folder that `phone-read --serve` on the Mac watches does the reading.
    static let standIn = ProcessInfo.processInfo.environment["HAND_READERS_FOLDER"].map { URL(fileURLWithPath: $0) }
    #endif
}

/// The model in memory, one add-on at a time. Let go of it to have the memory back.
actor HandReader {
    struct Answer: Sendable { let text: String, sure: Double }
    /// What the first reader wrote for each box: the others' guess.
    private var said: [[Int]: String] = [:]

    #if targetEnvironment(simulator)
    private var asked = 0
    init(engine: URL?) throws {}
    let eyesTook = 0.0, loads = (files: 0, seconds: 0.0), trouble: String? = nil
    private var folded = false
    func use(_ pass: HandReaders.Pass, for boxes: Int) throws { folded = boxes >= HandReaders.worthFolding }

    private func read(_ pass: HandReaders.Pass, _ pictures: [[UInt8]], width: Int, height: Int, guesses: [[[Int32]]]) async throws -> [Answer]? {
        struct Reply: Decodable { let text: String, conf: Double }
        guard let folder = HandReaders.standIn else { throw EngineError.failed("no stand-in for the readers") }
        asked += 1
        let name = folder.appendingPathComponent("ask-\(ProcessInfo.processInfo.processIdentifier)-\(asked)"), reply = name.appendingPathExtension("reply")
        try Data(pictures.joined()).write(to: name.appendingPathExtension("gray"))
        let ask: [String: Any] = ["width": width, "height": height, "most": pass.most, "addOns": pass.addOns, "fold": folded, "look": pass.look.rawValue, "large": pass.onGraphics, "guesses": guesses]
        try JSONSerialization.data(withJSONObject: ask).write(to: name.appendingPathExtension("json"), options: .atomic)
        while !FileManager.default.fileExists(atPath: reply.path) { try await Task.sleep(nanoseconds: 20_000_000) }
        defer { try? FileManager.default.removeItem(at: reply) }
        return try JSONDecoder().decode([Reply].self, from: Data(contentsOf: reply)).map { Answer(text: $0.text, sure: $0.conf) }
    }
    #else
    private var reader: CardReader
    private let folder: URL
    private var engine: URL?
    /// Why the Neural Engine was given up, if it was.
    private(set) var trouble: String?
    private var inUse: (pass: HandReaders.Pass, boxes: Int)?
    /// Seconds the Neural Engine has worked.
    var eyesTook: Double { reader.eyesTook }
    var loads: (files: Int, seconds: Double) { reader.loads }

    /// `engine`: the files for the Neural Engine (`HandReaders.engine`).
    init(engine: URL?) throws {
        guard let folder = HandReaders.folder else { throw EngineError.failed("the readers are not in the app") }
        self.folder = folder
        self.engine = engine
        reader = try Self.reader(folder, engine)
    }

    private static func reader(_ folder: URL, _ engine: URL?) throws -> CardReader {
        let reader = try CardReader(model: folder, fixed: folder.appendingPathComponent("fixed.json"), eyes: engine)
        reader.waiting = 1
        reader.mayGoOn = { OnScreen.now.here }
        return reader
    }

    func use(_ pass: HandReaders.Pass, for boxes: Int) async throws {
        inUse = (pass, boxes)
        try await onScreen {
            try reader.use(pass.addOns.sorted { $0.key < $1.key }.map { (try AddOn(folder: folder.appendingPathComponent($0.key), half: true), share: $0.value) }, fold: boxes >= HandReaders.worthFolding, large: pass.onGraphics)
        }
    }

    /// iOS stops an app that uses the graphics chip while it is not on the screen: wait until it is, and do the piece
    /// of work again if the app left the screen in the middle of it. Any other failure gets one more try, because after
    /// it the whole scan is read by the older readers.
    private func onScreen<T>(_ work: () throws -> T) async throws -> T {
        var failed = false
        while true {
            await OnScreen.shared.wait()
            let left = OnScreen.now.left
            do { return try work() } catch {
                if OnScreen.now.left != left { continue }
                if failed { throw error }
                failed = true
            }
        }
    }

    private func read(_ pass: HandReaders.Pass, _ pictures: [[UInt8]], width: Int, height: Int, guesses: [[[Int32]]]) async throws -> [Answer]? {
        func answers() async throws -> [Answer]? {
            if pass.look.ofInk, engine == nil { return nil }   // the graphics chip is shown more of them (`larger`)
            return try await onScreen { try reader.read(pictures, width: width, height: height, most: pass.most, look: pass.look, guesses: guesses) }.map { Answer(text: $0.text, sure: $0.sure) }
        }
        do { return try await answers() } catch {
            // Should the Neural Engine fail, the graphics chip reads the rest: slower, and the same answers.
            guard engine != nil, let inUse else { throw error }
            trouble = "\(error)"
            engine = nil
            reader = try Self.reader(folder, nil)
            try await use(inUse.pass, for: inUse.boxes)
            return try await answers()
        }
    }
    #endif

    /// No answer for the pictures that are left to the graphics chip. `boxes`: the card and the row each is of.
    func read(_ pass: HandReaders.Pass, gray: Data, width: Int, height: Int, boxes: [[Int]]) async throws -> [Answer?] {
        let pictures = stride(from: 0, to: gray.count, by: width * height).map { [UInt8](gray[$0 ..< $0 + width * height]) }
        let here = pictures.indices.filter { !pass.look.ofInk || CardReader.inkFits(pictures[$0], width: width, height: height, look: pass.look) }
        guard !here.isEmpty else { return pictures.map { _ in nil } }
        let guesses = here.map { Labels.guesses(picture: pass.picture, row: boxes[$0][1], number: said[boxes[$0]] ?? "") }
        guard let answers = try await read(pass, here.map { pictures[$0] }, width: width, height: height, guesses: guesses) else { return pictures.map { _ in nil } }
        var all = [Answer?](repeating: nil, count: pictures.count)
        for (i, a) in zip(here, answers) where pass.look != .faintInk || a.sure >= CardReader.sureEnough { all[i] = a; if said[boxes[i]] == nil { said[boxes[i]] = a.text } }
        return all
    }
}

/// Whether the app is on the screen, for work that has to stop while it is not.
@MainActor
final class OnScreen {
    static let shared = OnScreen()

    /// The same, to be asked from any thread, in the middle of the work.
    final class Now: @unchecked Sendable {
        private let lock = NSLock()
        private var isHere = true, timesLeft = 0
        var here: Bool { lock.withLock { isHere } }
        /// How many times the app has left the screen.
        var left: Int { lock.withLock { timesLeft } }
        fileprivate func set(_ here: Bool) { lock.withLock { if isHere, !here { timesLeft += 1 }; isHere = here } }
    }
    nonisolated static let now = Now()

    private var waiting: [CheckedContinuation<Void, Never>] = []

    private init() {
        Self.now.set(UIApplication.shared.applicationState == .active)
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            Self.now.set(false)
        }
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                Self.now.set(true)
                self.waiting.forEach { $0.resume() }
                self.waiting = []
            }
        }
    }

    /// Seconds waited so far.
    private(set) var waited = 0.0

    func wait() async {
        guard !Self.now.here else { return }
        let t = Date()
        await withCheckedContinuation { waiting.append($0) }
        waited -= t.timeIntervalSinceNow
    }
}

// MARK: - Over a whole scan

struct HandBoxes: Decodable { let boxes: [[Int]] }
struct HandUnsettled: Decodable { let boxes: [[Int]], tally: [[Int]], plus: [[Int]], copy: [[Int]], rowCopy: [[Int]] }
struct HandPictures: Decodable { let width: Int, height: Int, gray: String }
struct HandCards: Decodable {
    let cards: [ScanCard]
    let detail: [Detail]?
    /// One box, for checking: `ReadBox` and `BoxAnswer` in src/lib/reader-rules.ts.
    struct Detail: Codable {
        let card: String, row: Int, reads: [String: [Double]], tally: [Double]?, copy: String?, rowCopy: String
        let value: Int, why: String?, sure: Double
    }
}

extension Engine {
    /// Where the time of the last reading went, a line for each reader (READER_TIMING writes it down).
    static var handTimes: [String] = []

    /// Has every box of the scan read by the handwriting readers, and gives the cards back with their numbers and only the boxes a person has to see left to check.
    func handReading() async throws -> [ScanCard] {
        let all: HandBoxes = try await call("handStart", params: [String: String]())
        guard !all.boxes.isEmpty else { return try await (call("handFinish", params: [String: String]()) as HandCards).cards }
        // The phone would lock itself long before it is done.
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }

        let began = Date(), waited = OnScreen.shared.waited, left = OnScreen.now.left
        var timed: [String] = []
        defer { Self.handTimes = timed }
        await OnScreen.shared.wait()
        #if targetEnvironment(simulator)
        let engine: URL? = nil, noEngine: String? = nil
        #else
        readersProgress(0, of: 1, stage: "ready")
        let engine = await HandReaders.engine.value, noEngine = HandReaders.noEngine
        #endif
        let reader = try await Task.detached(priority: .userInitiated) { try HandReader(engine: engine) }.value
        // Work done and to do, in readings. How many boxes need the other readers and the checks is not known at first: usually one in ten, and as much again as one reader on every box.
        var done = 0, second = all.boxes.count, again = all.boxes.count / 6, third = all.boxes.count / 10, others = all.boxes.count / 20, checks = all.boxes.count
        /// Gives back the boxes that were left unread.
        @discardableResult func run(_ passes: [HandReaders.Pass], over boxes: [[Int]]) async throws -> [[Int]] {
            guard !boxes.isEmpty else { return [] }
            var unread: [[Int]] = []
            for pass in passes {
                var t = Date(), pictured = 0.0, reading = 0.0
                let eyesBefore = await reader.eyesTook, loadsBefore = await reader.loads
                func lap() -> Double { defer { t = Date() }; return -t.timeIntervalSinceNow }
                try await reader.use(pass, for: boxes.count)
                let ready = lap()
                let parts = stride(from: 0, to: boxes.count, by: HandReaders.together).map { Array(boxes[$0 ..< min($0 + HandReaders.together, boxes.count)]) }
                func pictures(_ part: [[Int]]) async throws -> HandPictures { try await call("handPictures", params: ["kind": pass.picture, "boxes": part] as [String: Any]) }
                // The next pictures are made while these are read: the reading is the graphics chip's work, the pictures are not.
                var coming = Task { try await pictures(parts[0]) }
                defer { coming.cancel() }
                for (i, part) in parts.enumerated() {
                    let made = try await coming.value
                    pictured += lap()
                    if i + 1 < parts.count { coming = Task { try await pictures(parts[i + 1]) } }
                    guard let gray = Data(base64Encoded: made.gray), gray.count == made.width * made.height * part.count else { throw EngineError.failed("the boxes' pictures did not arrive whole") }
                    let answers = try await reader.read(pass, gray: gray, width: made.width, height: made.height, boxes: part)
                    reading += lap()
                    let reads: [[Any]] = zip(part, answers).compactMap { box, a in a.map { [box[0], box[1], $0.text, $0.sure] } }
                    unread += zip(part, answers).filter { $0.1 == nil }.map { $0.0 }
                    let _: EngineAck = try await call("handReads", params: ["reader": pass.reader, "reads": reads] as [String: Any])
                    done += reads.count
                    readersProgress(done, of: all.boxes.count + second + again + third + others * (HandReaders.rest.count + 1) + checks, stage: "hand")
                }
                let loads = await reader.loads
                timed.append(String(format: "%@: %d boxes, %d left, ready %.1f s, waiting for pictures %.1f s, reading %.1f s, of which the Neural Engine %.1f s, and %d files loaded in %.1f s", pass.reader, boxes.count, unread.count, ready, pictured, reading, await reader.eyesTook - eyesBefore, loads.files - loadsBefore.files, loads.seconds - loadsBefore.seconds))
            }
            return unread
        }
        try await run([HandReaders.first], over: all.boxes)
        let asked: HandBoxes = try await call("handSecond", params: [String: String]())
        second = asked.boxes.count
        try await run([HandReaders.second], over: asked.boxes)
        let light: HandBoxes = try await call("handAgain", params: [String: String]())
        let more = HandReaders.has(HandReaders.again) ? light.boxes : []
        again = more.count
        try await run([HandReaders.again], over: more)
        let unsettled: HandUnsettled = try await call("handUnsettled", params: [String: String]())
        third = unsettled.boxes.count
        others = third / 2
        checks = unsettled.tally.count + unsettled.plus.count + unsettled.copy.count + unsettled.rowCopy.count
        try await run([HandReaders.third], over: unsettled.boxes)
        let open: HandBoxes = try await call("handOpen", params: [String: String]())
        others = open.boxes.count
        try await run([HandReaders.tallies], over: unsettled.tally)
        try await run(HandReaders.rest, over: open.boxes)   // the first of them is the reader that counted the tallies
        try await run([HandReaders.plus], over: unsettled.plus)
        try await run([HandReaders.copy], over: unsettled.copy)
        let rows: HandBoxes = try await call("handRows", params: ["boxes": unsettled.rowCopy])
        checks += rows.boxes.count - unsettled.rowCopy.count
        try await run([HandReaders.copyRow], over: rows.boxes)
        // Not while the Neural Engine copies: with the files of one chip and the layers of the other in memory an iPhone 16 had
        // 0.5 GB left for the app, and iOS closed it (1 January 2027).
        let last: HandBoxes = try await call("handLast", params: [String: String]())
        try await run([HandReaders.larger], over: run([HandReaders.largeFaint], over: run([HandReaders.large], over: last.boxes)))
        timed.append(String(format: "off the screen %d times, %.0f s; %@", OnScreen.now.left - left, OnScreen.shared.waited - waited, await reader.trouble.map { "Neural Engine given up: " + $0 } ?? noEngine.map { "no Neural Engine: " + $0 } ?? "no trouble"))
        #if DEBUG
        // What every reader said about every box, for checking the app against the tests.
        let finished: HandCards = try await call("handFinish", params: ["detail": true])
        if let detail = finished.detail, let data = try? JSONEncoder().encode(detail) {
            try? data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("hand-readers.json"))
        }
        #else
        let finished: HandCards = try await call("handFinish", params: [String: String]())
        #endif
        print("handwriting: \(all.boxes.count) boxes, \(third) for a third reader, \(others) for every one, \(Int(-began.timeIntervalSinceNow)) s")
        return finished.cards
    }
}

// MARK: - Timing

#if READER_TIMING && !targetEnvironment(simulator)
import MLX

/// Only in builds made with READER_TIMING. Started with TIMING=pictures, reads the sets of pictures in Documents/timing
/// with every setting by turns; with TIMING=scan, reads the PDF there as a cleanup, with no screens. Writes what was
/// read and how long it took to Documents/timing/out.
enum ReaderTiming {
    private struct PictureSet: Decodable { let width: Int, height: Int, keys: [String] }
    private static let folder = URL.documentsDirectory.appendingPathComponent("timing"), out = folder.appendingPathComponent("out")
    @MainActor private static var log = ""

    @MainActor static func note(_ s: String) {
        print("timing:", s); log += s + "\n"
        try? log.write(to: out.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
    }

    @MainActor static func run(_ engine: Engine) async {
        guard let what = ProcessInfo.processInfo.environment["TIMING"] else { return }
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        UIApplication.shared.isIdleTimerDisabled = true
        let gb = { (n: Int) in String(format: "%.2f GB", Double(n) / 1e9) }
        note("\(what): memory the app may still take \(gb(os_proc_available_memory())), heat \(ProcessInfo.processInfo.thermalState.rawValue), low power \(ProcessInfo.processInfo.isLowPowerModeEnabled), room on the phone \(gb(Int((try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage) ?? 0)))")
        do {
            if what == "awake" {
                // Only keeps the screen on, between tests: a locked phone cannot be tested.
            } else if what == "scan" {
                let pdf = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).first { $0.pathExtension == "pdf" }!
                let began = Date()
                var told = ""
                let result = try await engine.process(pdf: pdf) { p in
                    let now = "\(p.stage) \(Int(p.fraction * 20) * 5)%"   // how far it got, should the app be closed meanwhile
                    guard now != told else { return }
                    told = now
                    note("\(Int(-began.timeIntervalSinceNow)) s: \(now), heat \(ProcessInfo.processInfo.thermalState.rawValue), on screen \(UIApplication.shared.applicationState == .active)")
                }
                let boxes = result.cards.flatMap { c in c.cells.map { ["card": c.cardNumber, "row": $0.row, "value": $0.prefill?.value ?? -1, "why": $0.prefill?.why ?? ""] as [String: Any] } }
                try JSONSerialization.data(withJSONObject: boxes).write(to: out.appendingPathComponent("boxes.json"))
                Engine.handTimes.forEach(note)
                note("scan: \(result.cards.count) cards, \(boxes.count) boxes, \(Int(-began.timeIntervalSinceNow)) s, most memory \(gb(Memory.peakMemory)), heat \(ProcessInfo.processInfo.thermalState.rawValue)")
            } else {
                try await Task.detached(priority: .userInitiated) { try await pictures() }.value
            }
            note("finished")
        } catch { note("FAILED: \(error)") }
        UIApplication.shared.isIdleTimerDisabled = true   // a scan gives it back when it is done
    }

    private static func pictures() async throws {
        let glm = HandReaders.folder!
        var t = Date()
        let reader = try CardReader(model: glm, fixed: glm.appendingPathComponent("fixed.json"))
        await note(String(format: "loaded in %.1f s", -t.timeIntervalSinceNow))
        let n = Int(ProcessInfo.processInfo.environment["PICTURES"] ?? "") ?? 24
        for pass in [HandReaders.first, HandReaders.second] + HandReaders.rest.suffix(1) + [HandReaders.tallies, HandReaders.copy, HandReaders.copyRow] {
            let file = folder.appendingPathComponent("new-\(pass.picture)")
            guard let data = try? Data(contentsOf: file.appendingPathExtension("json")) else { continue }
            let set = try JSONDecoder().decode(PictureSet.self, from: data), gray = try Data(contentsOf: file.appendingPathExtension("gray"), options: .mappedIfSafe), size = set.width * set.height
            try reader.use(pass.addOns.sorted { $0.key < $1.key }.map { (try AddOn(folder: glm.appendingPathComponent($0.key), half: true), share: $0.value) }, fold: true)
            for waiting in [0, 1, 0, 1] {
                reader.waiting = waiting; Memory.peakMemory = 0; t = Date()
                var said: [[String: Any]] = []
                for start in stride(from: 0, to: min(n, set.keys.count), by: HandReaders.together) {
                    let part = start ..< min(start + HandReaders.together, n, set.keys.count)
                    let answers = try reader.read(part.map { [UInt8](gray[$0 * size ..< ($0 + 1) * size]) }, width: set.width, height: set.height, most: pass.most, look: pass.look)
                    for (i, a) in zip(part, answers) { said.append(["key": set.keys[i], "text": a.text, "conf": a.sure]) }
                }
                try JSONSerialization.data(withJSONObject: said).write(to: out.appendingPathComponent("\(pass.reader)-\(waiting).json"))
                await note(String(format: "%@ waiting %d: %.3f s a picture, most memory %.2f GB, heat %d", pass.reader, waiting, -t.timeIntervalSinceNow / Double(said.count), Double(Memory.peakMemory) / 1e9, ProcessInfo.processInfo.thermalState.rawValue))
            }
        }
    }
}
#endif
