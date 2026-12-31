//
//  The handwriting readers: one model (GLM-OCR) with nine small add-ons
//  trained on the chapter's cards, run on the phone with MLX (ios/CardReader).
//
//  Swift only runs them. Which picture each one looks at is made by the engine
//  (src/lib/reader-pictures.ts), and what their answers come to, and which
//  boxes a person looks at, is decided there too (src/lib/reader-rules.ts):
//  both are held to the test code the readers were scored with.
//
//  The files (2.8 GB) are not in git. ios/pack-readers.py puts them in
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
    }

    /// Both read every box. Where they agree and are both very sure, no other reader is needed.
    static let first = [
        Pass(reader: "clean2", picture: "row", addOns: ["clean": 0.5, "crowdf": 0.5]),
        Pass(reader: "count", picture: "tallies", addOns: ["count": 1]),
    ]
    /// These read the other boxes, about one in six.
    static let rest = [
        Pass(reader: "more", picture: "tallies", addOns: ["more": 1]),
        Pass(reader: "marks", picture: "tallies", addOns: ["marks": 1]),
        Pass(reader: "full", picture: "row", addOns: ["full": 1]),
        Pass(reader: "hard", picture: "row", addOns: ["hard": 1]),
        Pass(reader: "crowd", picture: "row", addOns: ["crowd": 1]),
        Pass(reader: "soup", picture: "row", addOns: ["full": 0.5, "hard": 0.5]),
        Pass(reader: "soup4", picture: "row", addOns: ["full": 1 / 3, "hard": 1 / 3, "crowd": 1 / 3]),
        Pass(reader: "bigrow", picture: "big", addOns: ["bigrow": 1]),
    ]
    /// Every box again but the sure empty ones: the tallies counted with the number covered, and what the plain model copies, which is how sums and notes are found.
    static let checks = [
        Pass(reader: "tallycount", picture: "hidden", addOns: ["crowd": 1]),
        Pass(reader: "copy", picture: "copy", addOns: [:], most: 24),
        Pass(reader: "copyrow", picture: "copyrow", addOns: [:], most: 48),
    ]

    static let folder = Bundle.main.url(forResource: "readers", withExtension: nil)?.appendingPathComponent("glm")

    /// The most memory a reading was seen to take, 2.9 GB, and some to spare.
    private static let memoryNeeded = 3_300_000_000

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

    #if targetEnvironment(simulator)
    private var asked = 0
    init() throws {}
    func use(_ pass: HandReaders.Pass) throws {}

    func read(_ pass: HandReaders.Pass, gray: Data, width: Int, height: Int) async throws -> [Answer] {
        struct Reply: Decodable { let text: String, conf: Double }
        guard let folder = HandReaders.standIn else { throw EngineError.failed("no stand-in for the readers") }
        asked += 1
        let name = folder.appendingPathComponent("ask-\(ProcessInfo.processInfo.processIdentifier)-\(asked)"), reply = name.appendingPathExtension("reply")
        try gray.write(to: name.appendingPathExtension("gray"))
        let ask: [String: Any] = ["width": width, "height": height, "most": pass.most, "addOns": pass.addOns]
        try JSONSerialization.data(withJSONObject: ask).write(to: name.appendingPathExtension("json"), options: .atomic)
        while !FileManager.default.fileExists(atPath: reply.path) { try await Task.sleep(nanoseconds: 20_000_000) }
        defer { try? FileManager.default.removeItem(at: reply) }
        return try JSONDecoder().decode([Reply].self, from: Data(contentsOf: reply)).map { Answer(text: $0.text, sure: $0.conf) }
    }
    #else
    private let reader: CardReader
    private let folder: URL

    init() throws {
        guard let folder = HandReaders.folder else { throw EngineError.failed("the readers are not in the app") }
        self.folder = folder
        reader = try CardReader(model: folder, fixed: folder.appendingPathComponent("fixed.json"))
        reader.mayGoOn = { OnScreen.now.here }
    }

    func use(_ pass: HandReaders.Pass) async throws {
        try await onScreen {
            try reader.use(pass.addOns.sorted { $0.key < $1.key }.map { (try AddOn(folder: folder.appendingPathComponent($0.key), half: true), share: $0.value) })
        }
    }

    /// iOS stops an app that uses the graphics chip while it is not on the screen: wait until it is, and do the piece
    /// of work again if the app left the screen in the middle of it. Any other failure is a failure.
    private func onScreen<T>(_ work: () throws -> T) async throws -> T {
        while true {
            await OnScreen.shared.wait()
            let left = OnScreen.now.left
            do { return try work() } catch { if OnScreen.now.left == left { throw error } }
        }
    }

    func read(_ pass: HandReaders.Pass, gray: Data, width: Int, height: Int) async throws -> [Answer] {
        var out: [Answer] = []
        for start in stride(from: 0, to: gray.count, by: width * height) {
            let picture = [UInt8](gray[start ..< start + width * height])
            let a = try await onScreen { try reader.read(picture, width: width, height: height, most: pass.most) }
            out.append(Answer(text: a.text, sure: a.sure))
        }
        return out
    }
    #endif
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

    func wait() async {
        guard !Self.now.here else { return }
        await withCheckedContinuation { waiting.append($0) }
    }
}

// MARK: - Over a whole scan

struct HandBoxes: Decodable { let boxes: [[Int]] }
struct HandUnsettled: Decodable { let boxes: [[Int]], check: [[Int]] }
struct HandPictures: Decodable { let width: Int, height: Int, gray: String }
struct HandCards: Decodable {
    let cards: [ScanCard]
    let detail: [Detail]?
    /// One box, for checking: `ReadBox` and `BoxAnswer` in src/lib/reader-rules.ts.
    struct Detail: Codable {
        let card: String, row: Int, reads: [String: [Double]], tally: [Double]?, copy: String, rowCopy: String
        let value: Int, why: String?, sure: Double
    }
}

extension Engine {
    /// Has every box of the scan read by the handwriting readers, and gives the cards back with their numbers and only the boxes a person has to see left to check.
    func handReading() async throws -> [ScanCard] {
        let all: HandBoxes = try await call("handStart", params: [String: String]())
        guard !all.boxes.isEmpty else { return try await (call("handFinish", params: [String: String]()) as HandCards).cards }
        // The phone would lock itself long before it is done.
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }

        let began = Date()
        await OnScreen.shared.wait()
        let reader = try await Task.detached(priority: .userInitiated) { try HandReader() }.value
        // Work done and to do, in readings. How many boxes need the other readers and the checks is not known at first: usually one in six, and half.
        var done = 0, others = all.boxes.count / 6, checked = all.boxes.count / 2
        func run(_ passes: [HandReaders.Pass], over boxes: [[Int]]) async throws {
            guard !boxes.isEmpty else { return }
            for pass in passes {
                try await reader.use(pass)
                for start in stride(from: 0, to: boxes.count, by: 8) {
                    let part = Array(boxes[start ..< min(start + 8, boxes.count)])
                    let made: HandPictures = try await call("handPictures", params: ["kind": pass.picture, "boxes": part] as [String: Any])
                    guard let gray = Data(base64Encoded: made.gray), gray.count == made.width * made.height * part.count else { throw EngineError.failed("the boxes' pictures did not arrive whole") }
                    let answers = try await reader.read(pass, gray: gray, width: made.width, height: made.height)
                    let reads: [[Any]] = zip(part, answers).map { [$0[0], $0[1], $1.text, $1.sure] }
                    let _: EngineAck = try await call("handReads", params: ["reader": pass.reader, "reads": reads] as [String: Any])
                    done += part.count
                    readersProgress(done, of: all.boxes.count * HandReaders.first.count + others * HandReaders.rest.count + checked * HandReaders.checks.count, stage: "hand")
                }
            }
        }
        try await run(HandReaders.first, over: all.boxes)
        let unsettled: HandUnsettled = try await call("handUnsettled", params: [String: String]())
        others = unsettled.boxes.count
        checked = unsettled.check.count
        try await run(HandReaders.rest, over: unsettled.boxes)
        try await run(HandReaders.checks, over: unsettled.check)
        #if DEBUG
        // What every reader said about every box, for checking the app against the tests.
        let finished: HandCards = try await call("handFinish", params: ["detail": true])
        if let detail = finished.detail, let data = try? JSONEncoder().encode(detail) {
            try? data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("hand-readers.json"))
        }
        #else
        let finished: HandCards = try await call("handFinish", params: [String: String]())
        #endif
        print("handwriting: \(all.boxes.count) boxes, \(others) for every reader, \(Int(-began.timeIntervalSinceNow)) s")
        return finished.cards
    }
}
