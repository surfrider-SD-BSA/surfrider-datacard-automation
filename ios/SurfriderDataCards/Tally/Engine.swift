//
//  The reading pipeline, driven from Swift.
//
//  There is no Swift implementation of the reading in this app and there should
//  never be one. Registration, tally counting and digit recognition are
//  measured in HANDOFF.md against the TypeScript in src/, on 1,606 pages, and a
//  port would be a second implementation to keep in step with a set of figures
//  that took months to establish. So the same modules run here, in a WKWebView
//  with no interface attached: src/engine.ts is the other half of this file.
//
//  A fix to the reading is therefore a change to src/, followed by
//  ios/sync-web.sh. It is never a change to anything in this folder.
//
//  WHY THE WEB VIEW IS IN THE HIERARCHY. It is one point square at zero
//  opacity, which looks like a trick and is not: WebKit throttles timers in a
//  web view that is not part of a window, and `rasterizePdf` yields between
//  pages so that a progress bar can paint. Throttled, that yield turns a
//  116-page scan into several extra minutes of nothing. Attached and invisible,
//  it runs at full speed. See `EngineHost`, which RootView places.
//

import Foundation
import SwiftUI
import Vision
import WebKit

// MARK: - What comes back

struct ScanCell: Decodable, Identifiable, Hashable {
    struct Prefill: Decodable, Hashable {
        /// Ours, or the tuned reader's where two others read it too (`tunedValue` in prefill.ts).
        var value: Int
        /// How sure the reading is; changed with `value` (`mainReading` in prefill.ts).
        var confidence: Double
        /// "tally" | "digits" | "agreed" | "split" -- which reader spoke.
        let source: String

        /// Whether the engine took this reading as the answer, which means this
        /// cell is not on the review list and nobody will be shown it.
        ///
        /// Optional, and absent means false: the app ships a copy of the web
        /// bundle and a build against a stale one should put every cell in
        /// front of a person rather than none. `AUTO_ACCEPT` in
        /// src/lib/prefill.ts is where the threshold lives and what it costs.
        var autoAccepted: Bool?
        /// Why the handwriting readers ask for a person (`Why` in src/lib/reader-rules.ts); nil when they do not, or did not read it.
        var why: String?

        var takenAsRead: Bool { autoAccepted == true }

        /// What to call this box, in the reviewer's words.
        ///
        /// The reader is named because they are not worth the same and the
        /// reviewer is entitled to know which claim they are being asked to
        /// check. "read" is the weakest of the three and is named differently
        /// on purpose. Mirrors `prefillTag` in src/lib/prefill.ts.
        var tag: String {
            if let why {
                switch why {
                case "sum or note", "word": return "a sum or a note: check it"
                case "tally or mark", "one with tallies", "tallies do not fit": return "tallies or a mark: check it"
                default: return "not sure: check it"
                }
            }
            switch source {
            case "digits": return "read: check it"
            case "agreed": return "counted twice: check it"
            // Nothing was read in this cell. The number in the box is a
            // starting point and not a claim, and saying so is the only thing
            // that separates it from a reading on screen.
            case "placeholder": return "nothing read: type it"
            default: return "counted: check it"
            }
        }
    }

    let row: Int
    /// The template's name, which the spreadsheet keeps.
    let itemName: String
    /// The card's printed words, which the screens show. Optional, so a build
    /// against an older web bundle falls back to the template's name.
    let cardLabel: String?
    let cardNote: String?
    let section: String
    let side: String
    let hasValue: Bool
    let tallyOnly: Bool
    let pageNumber: Int
    var prefill: Prefill?

    var id: Int { row }

    /// What to call the item on screen: what is printed on the paper card.
    var label: String { cardLabel ?? itemName }
}

struct ScanCard: Decodable, Identifiable, Hashable {
    let cardNumber: Int
    /// Card 1 is column C. Never inferred from where the ink is.
    let column: String
    let missingSides: [String]
    var cells: [ScanCell]

    var id: Int { cardNumber }
}

struct ScanPage: Decodable, Hashable {
    let pageNumber: Int
    let side: String
    let trusted: Bool
    /// How well the printed section banners landed. The figure a refusal is
    /// made on, and the one screen 5 shows rather than a generic failure.
    let bannerOverlap: Double
}

struct ScanProblem: Decodable, Hashable {
    let kind: String
    let message: String
    let pages: [Int]
}

struct ScanSeed: Decodable, Hashable {
    let date: String
    let shoreline: String
}

struct ScanResult: Decodable {
    let fileName: String
    let fileSize: Int
    let pageCount: Int
    let seeded: ScanSeed?
    let pages: [ScanPage]
    let minBannerOverlap: Double
    let problems: [ScanProblem]
    var cards: [ScanCard]
    /// What volunteers wrote beside "Other (write-in)", keyed "card:row", as
    /// the phone read it (`readWriteIns`). Not from the engine's process call.
    var writeIns: [String: String]?
    /// The handwriting readers could not run or failed, so the older, weaker readers read this scan. Nobody is left to guess: ReadingScreen says so.
    var olderReaders: Bool?
}

/// [card, row, text] for each write-in row something was read in (`writeInTexts` in src/engine.ts).
struct WriteInTexts: Decodable {
    struct Entry: Decodable {
        let card: Int
        let row: Int
        let text: String
        init(from decoder: Decoder) throws {
            var c = try decoder.unkeyedContainer()
            card = try c.decode(Int.self)
            row = try c.decode(Int.self)
            text = try c.decode(String.self)
        }
    }
    let writeIns: [Entry]
}

/// A tally-only box's strip of strokes (`tallyStripBoxes` in src/engine.ts).
struct TallyBox: Decodable, Sendable {
    let cardNumber: Int
    let row: Int
    let png: String
}

struct SecondBox: Decodable, Sendable {
    let cardNumber: Int
    let row: Int
    let png: String
    /// The wider crop our tuned reader was trained on (`secondOpinionBoxes` in src/engine.ts).
    let wide: String?
    /// Our own reading of the box.
    let value: Int
}

/// [card, row, taken] for every cell, after the second opinion.
struct SecondRanked: Decodable {
    struct Entry: Decodable {
        let card: Int
        let row: Int
        let accepted: Bool
        /// The number to fill the box with instead of ours, if any, and how sure it is.
        let value: Int?
        let confidence: Double?
        init(from decoder: Decoder) throws {
            var c = try decoder.unkeyedContainer()
            card = try c.decode(Int.self)
            row = try c.decode(Int.self)
            accepted = try c.decode(Bool.self)
            value = c.isAtEnd ? nil : try c.decodeIfPresent(Int.self)
            confidence = c.isAtEnd ? nil : try c.decodeIfPresent(Double.self)
        }
    }
    let accepted: [Entry]
    /// The written boxes doubtful enough for more readers, as [card, row] (`middleReading`).
    let doubtful: [[Int]]?
}

struct CropResult: Decodable {
    let width: Int
    let height: Int
    /// Base64 PNG. Not a data URL -- the prefix would only be stripped here.
    let png: String

    var image: UIImage? {
        Data(base64Encoded: png).flatMap(UIImage.init(data:))
    }
}

struct ExportResult: Decodable {
    let filename: String
    let xlsx: String

    var bytes: Data? { Data(base64Encoded: xlsx) }
}

struct EngineProgress {
    /// "opening" | "reading" | "pairing" | "done"
    var stage: String = "opening"
    var fraction: Double = 0
    var pageNumber: Int?
    var total: Int?
}

/// A method that answers `{ ok: true }` and nothing else.
struct EngineAck: Decodable {}

enum EngineError: LocalizedError {
    case notReady
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .notReady: return "The reader has not finished starting up."
        case .failed(let message): return message
        }
    }
}

// MARK: -

@MainActor
final class Engine: NSObject, ObservableObject {

    /// True once engine.html has parsed and the reference card is in memory.
    @Published private(set) var ready = false
    @Published private(set) var progress = EngineProgress()

    private var webView: WKWebView!
    private var nextID = 1
    private var pending: [Int: CheckedContinuation<Data, Error>] = [:]
    private var loadedContinuations: [CheckedContinuation<Void, Never>] = []
    private var loaded = false

    override init() {
        super.init()

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(WebAssetSchemeHandler(), forURLScheme: WebAssetSchemeHandler.scheme)
        config.userContentController.add(self, name: "tally")

        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
        webView.navigationDelegate = self
        webView.isOpaque = false
        webView.isUserInteractionEnabled = false
        // Safari's Web Inspector is the only way to see inside the pipeline
        // once it is in the app. iOS 16.4 and up; the deployment target is
        // 16.0, so it is asked for rather than assumed.
        if #available(iOS 16.4, *) { webView.isInspectable = true }

        var components = URLComponents()
        components.scheme = WebAssetSchemeHandler.scheme
        components.host = WebAssetSchemeHandler.host
        components.path = "/engine.html"
        webView.load(URLRequest(url: components.url!))
    }

    /// The view RootView plants so the web view is in a window. Invisible.
    var host: some View { EngineHost(webView: webView) }

    // MARK: - Starting up

    /// Load the reference card, the cell maps and the digit model.
    ///
    /// Worth doing before the volunteer has anything to wait for: it is a few
    /// megabytes off local storage, and doing it here means the reading starts
    /// the moment a scan arrives rather than a second later.
    func open() async {
        await waitForLoad()
        let _: EngineAck? = try? await call("open", params: [String: String]())
        ready = true
    }

    private func waitForLoad() async {
        if loaded { return }
        await withCheckedContinuation { continuation in
            loadedContinuations.append(continuation)
        }
    }

    // MARK: - Work

    /// Read a scan into cards and cells.
    ///
    /// The PDF is staged in the scheme handler's inbox and fetched by the page,
    /// rather than passed as a string: a scan is tens of megabytes, and base64
    /// through `evaluateJavaScript` would be that again with a JavaScript
    /// parser in front of it.
    func process(pdf url: URL, typed: [CellKey] = [], onProgress: @escaping (EngineProgress) -> Void) async throws -> ScanResult {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let token = WebAssetSchemeHandler.stage(url)
        defer { WebAssetSchemeHandler.unstage(token) }

        progressObserver = onProgress
        defer { progressObserver = nil }
        // A new scan starts from nothing: the last one's "done" left the bar full
        // while a big file was still being opened.
        progress = EngineProgress(stage: "opening", fraction: 0)

        let hand = HandReaders.available
        var result: ScanResult = try await call("process", params: [
            "url": "\(WebAssetSchemeHandler.scheme)://\(WebAssetSchemeHandler.host)/__inbox/\(token)",
            "fileName": url.lastPathComponent,
            "fileSize": size,
            "rows": hand,
            // Stay on the list whatever this reading finds (`ProcessParams.typed` in src/engine.ts).
            "typed": typed.map { [$0.card, $0.row] },
        ] as [String: Any])
        // Before the handwriting readers: a thing named with no number beside it is one of them (`handFinish`).
        await readWriteIns(on: &result)
        // The handwriting readers' numbers stand on their own. Should they fail, the scan is read as it was before them.
        var cards: [ScanCard]?
        if hand { do { cards = try await handReading() } catch { Self.handTimes.append("the handwriting readers failed: \(error)") } }
        if let cards {
            result.cards = cards
        } else {
            result.olderReaders = true
            await secondOpinion(on: &result)
        }
        return result
    }

    /// Read what volunteers wrote beside "Other (write-in)" with Apple's text
    /// reader, on the phone. Its words are a guess at handwriting, so they are
    /// shown on the checking screen and can be changed there; anything going
    /// wrong here leaves the write-ins empty, as before.
    private func readWriteIns(on result: inout ScanResult) async {
        let areas: [TallyBox] = (try? await call("writeInAreas", params: [String: String]())) ?? []
        guard !areas.isEmpty else { return }
        progress = EngineProgress(stage: "writeins", fraction: 0)
        let lines = await Task.detached(priority: .userInitiated) {
            stride(from: 0, to: areas.count, by: Self.writeInTiles).flatMap { start in
                Self.writeInLines(Array(areas[start..<min(start + Self.writeInTiles, areas.count)]))
            }
        }.value
        let reads: [[Any]] = zip(areas, lines).map { [$0.cardNumber, $0.row, $1] }
        guard let texts: WriteInTexts = try? await call("writeInTexts", params: ["reads": reads]) else { return }
        result.writeIns = Dictionary(texts.writeIns.map { ("\($0.card):\($0.row)", $0.text) }, uniquingKeysWith: { a, _ in a })
    }

    nonisolated private static let writeInTiles = 10

    /// The lines Apple's text reader finds in each write-in picture, top to
    /// bottom. The pictures are stacked on white and read as one, which is many
    /// times faster than one at a time (as with `appleReadings`); a line belongs
    /// to the picture its middle falls in. Language correction is on: these are
    /// words ("rubber band"), not digits.
    nonisolated private static func writeInLines(_ areas: [TallyBox]) -> [[String]] {
        let images = areas.map { Data(base64Encoded: $0.png).flatMap { UIImage(data: $0)?.cgImage } }
        let gap = tileGap
        let width = (images.compactMap { $0?.width }.max() ?? 0) + 2 * gap
        let height = images.reduce(gap) { $0 + ($1?.height ?? 0) + gap }
        guard width > 2 * gap,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return areas.map { _ in [] } }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        var rects: [CGRect?] = []
        var top = gap
        for image in images {
            guard let image else { rects.append(nil); continue }
            let rect = CGRect(x: gap, y: height - top - image.height, width: image.width, height: image.height)
            ctx.draw(image, in: rect)
            rects.append(rect)
            top += image.height + gap
        }
        guard let mosaic = ctx.makeImage() else { return areas.map { _ in [] } }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["en-US"]
        try? VNImageRequestHandler(cgImage: mosaic).perform([request])

        var found: [[(y: Double, x: Double, text: String)]] = areas.map { _ in [] }
        for observation in request.results ?? [] {
            guard let text = observation.topCandidates(1).first?.string else { continue }
            let b = observation.boundingBox
            let middle = CGPoint(x: b.midX * Double(width), y: b.midY * Double(height))
            guard let k = rects.firstIndex(where: { $0?.contains(middle) == true }) else { continue }
            found[k].append((-middle.y, middle.x, text))
        }
        return found.map { $0.sorted { abs($0.y - $1.y) > 8 ? $0.y < $1.y : $0.x < $1.x }.map(\.text) }
    }

    /// Have Apple's text reader look again at every box read as written digits,
    /// and let the engine show first the ones it reads differently.
    ///
    /// Not a reader in its own right: it answers on one box in five and is
    /// further off than ours where it does. But where it answers and disagrees,
    /// ours has usually lost a digit. See `SECOND_DISAGREES_CONFIDENCE` in
    /// src/lib/prefill.ts for what it is worth. Anything going wrong here
    /// leaves the engine's own ranking, which is what Android uses.
    private func secondOpinion(on result: inout ScanResult) async {
        let boxes: [SecondBox] = (try? await call("secondOpinionBoxes", params: [String: String]())) ?? []
        // The tally-only boxes' strips, for our tally readers (tallyFromReaders in prefill.ts).
        let strips: [TallyBox] = (try? await call("tallyStripBoxes", params: [String: String]())) ?? []
        guard !boxes.isEmpty || !strips.isEmpty else { return }
        // Off the main thread, and many boxes to a picture: Vision is ten times
        // faster on 36 boxes tiled 3 by 12 than on each alone, and as good
        // (out/exp/vis/mosaic.swift). Running pictures side by side is slower.
        let (opinions, texts, tuned, check, counts) = await Task.detached(priority: .userInitiated) {
            let apple = stride(from: 0, to: boxes.count, by: Self.tileColumns * Self.tileRows).flatMap { start in
                Self.appleReadings(Array(boxes[start..<min(start + Self.tileColumns * Self.tileRows, boxes.count)]))
            }
            // The open readers on the same crops (OtherReaders.swift), as text;
            // the engine turns it into numbers the way it was scored.
            let began = Date()
            let pngs = boxes.map { Data(base64Encoded: $0.png) ?? Data() }
            // Our tuned reader first, on every written box: its number is the
            // one filled in (mainReading in prefill.ts), so the others vote on it.
            let wide = boxes.map { Data(base64Encoded: $0.wide ?? $0.png) ?? Data() }
            let tuned = OtherReaders.readMain(wide) { done in
                // Every 8 boxes is plenty for a bar, and keeps the main thread free.
                if done % 8 == 0 || done == pngs.count {
                    Task { @MainActor in self.readersProgress(done, of: pngs.count) }
                }
            }
            let check = OtherReaders.readCheck(wide, main: tuned)
            let main = zip(boxes, tuned).map { box, t in OtherReaders.number(t) ?? box.value }
            var appleDisagrees = Set<Int>()
            for o in apple where o.count == 3 {
                if let b = boxes.firstIndex(where: { $0.cardNumber == o[0] && $0.row == o[1] }), main[b] != o[2] {
                    appleDisagrees.insert(b)
                }
            }
            let texts = OtherReaders.read(pngs, values: main, flagged: boxes.indices.map(appleDisagrees.contains))
            let readings = strips.count * OtherReaders.tallyNames.count
            let counts = OtherReaders.readTally(strips.map { Data(base64Encoded: $0.png) ?? Data() }) { done in
                if done % 4 == 0 || done == readings {
                    Task { @MainActor in self.readersProgress(done, of: readings, stage: "tally") }
                }
            }
            #if DEBUG
            // What each reader read, for checking the phone against out/exp/wa/phone.py.
            let dump: [String: Any] = [
                "seconds": Date().timeIntervalSince(began),
                "boxes": Dictionary(uniqueKeysWithValues: zip(zip(boxes, texts), tuned).map { bt, u in
                    ("\(bt.0.cardNumber):\(bt.0.row)", bt.1.map { $0 ?? "" } + [u ?? ""])
                }),
                "tally": Dictionary(uniqueKeysWithValues: zip(strips, counts).map { strip, t in
                    ("\(strip.cardNumber):\(strip.row)", t.map { $0 ?? "" })
                }),
            ]
            if let data = try? JSONSerialization.data(withJSONObject: dump) {
                try? data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("other-readers.json"))
            }
            #endif
            return (apple, texts, tuned, check, counts)
        }.value
        let others: [[Any]] = zip(boxes, texts).map { box, t in
            [box.cardNumber, box.row, t.map { $0.map { $0 as Any } ?? NSNull() }]
        }
        let tunedParams: [[Any]] = zip(boxes, zip(tuned, check)).compactMap { box, tc in
            tc.0.map { [box.cardNumber, box.row, $0, tc.1.map { $0 as Any } ?? NSNull()] }
        }
        let tallyParams: [[Any]] = zip(strips, counts).map { strip, t in
            [strip.cardNumber, strip.row, t.map { $0.map { $0 as Any } ?? NSNull() }]
        }
        let params: [String: Any] = ["opinions": opinions, "others": others, "tuned": tunedParams, "tally": tallyParams]
        guard var ranked: SecondRanked = try? await call("secondOpinions", params: params) else { return }
        // Then more tuned readers on the boxes still doubtful, and the cells ranked again with them.
        let doubtful = Set((ranked.doubtful ?? []).map { "\($0[0]):\($0[1])" })
        let picked = boxes.filter { doubtful.contains("\($0.cardNumber):\($0.row)") }
        if !picked.isEmpty {
            let readings = picked.count * OtherReaders.middleNames.count
            let middle = await Task.detached(priority: .userInitiated) {
                OtherReaders.readMiddle(picked.map { Data(base64Encoded: $0.wide ?? $0.png) ?? Data() }) { done in
                    if done % 4 == 0 || done == readings {
                        Task { @MainActor in self.readersProgress(done, of: readings, stage: "middle") }
                    }
                }
            }.value
            var again = params
            again["middle"] = zip(picked, middle).map { box, t in
                [box.cardNumber, box.row, t.map { $0.map { $0 as Any } ?? NSNull() }] as [Any]
            }
            if let reranked: SecondRanked = try? await call("secondOpinions", params: again) { ranked = reranked }
        }
        var taken: [String: Bool] = [:], better: [String: (value: Int, confidence: Double?)] = [:]
        for entry in ranked.accepted {
            taken["\(entry.card):\(entry.row)"] = entry.accepted
            if let v = entry.value { better["\(entry.card):\(entry.row)"] = (v, entry.confidence) }
        }
        for c in result.cards.indices {
            for k in result.cards[c].cells.indices {
                let key = "\(result.cards[c].cardNumber):\(result.cards[c].cells[k].row)"
                if let t = taken[key], result.cards[c].cells[k].prefill != nil {
                    result.cards[c].cells[k].prefill?.autoAccepted = t
                }
                if let b = better[key], result.cards[c].cells[k].prefill != nil {
                    result.cards[c].cells[k].prefill?.value = b.value
                    if let confidence = b.confidence { result.cards[c].cells[k].prefill?.confidence = confidence }
                }
            }
        }
    }

    nonisolated private static let tileColumns = 3
    nonisolated private static let tileRows = 12
    nonisolated private static let tileGap = 60

    /// Apple's best reading of each box as a number, as [card, row, value],
    /// read from one picture with the boxes tiled on white. A line of text
    /// belongs to the box its middle falls in. Letters it commonly sees for
    /// handwritten digits are read as those digits; the candidate with the
    /// highest confidence that has any digit in it wins. This is the rule
    /// `out/exp/vis/score.cjs` measured.
    nonisolated private static func appleReadings(_ boxes: [SecondBox]) -> [[Int]] {
        let images = boxes.map { Data(base64Encoded: $0.png).flatMap { UIImage(data: $0)?.cgImage } }
        let cellW = (images.compactMap { $0?.width }.max() ?? 0) + tileGap
        let cellH = (images.compactMap { $0?.height }.max() ?? 0) + tileGap
        let width = tileColumns * cellW + tileGap, height = tileRows * cellH + tileGap
        guard cellW > tileGap,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return [] }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        var rects: [CGRect?] = []
        for (k, image) in images.enumerated() {
            guard let image else { rects.append(nil); continue }
            let x = tileGap + (k % tileColumns) * cellW, top = tileGap + (k / tileColumns) * cellH
            let rect = CGRect(x: x, y: height - top - image.height, width: image.width, height: image.height)
            ctx.draw(image, in: rect)
            rects.append(rect)
        }
        guard let mosaic = ctx.makeImage() else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try? VNImageRequestHandler(cgImage: mosaic).perform([request])

        let lookalike: [Character: Character] = [
            "l": "1", "I": "1", "|": "1", "i": "1", "!": "1", "O": "0", "o": "0", "D": "0", "Q": "0",
            "S": "5", "s": "5", "Z": "2", "z": "2", "B": "8", "g": "9", "q": "9", "G": "6", "b": "6",
            "T": "7", "A": "4",
        ]
        var best: [Int: (value: Int, confidence: Float)] = [:]
        let half = Double(tileGap) / 2
        for observation in request.results ?? [] {
            let b = observation.boundingBox
            let middle = CGPoint(x: b.midX * Double(width), y: b.midY * Double(height))
            guard let k = rects.firstIndex(where: { $0?.insetBy(dx: -half, dy: -half).contains(middle) == true }) else { continue }
            for candidate in observation.topCandidates(5) {
                let digits = String(candidate.string.filter { !$0.isWhitespace }
                    .map { lookalike[$0] ?? $0 }.filter(\.isASCII).filter(\.isNumber))
                guard !digits.isEmpty else { continue }
                let value = min(Int(digits.prefix(6)) ?? 999, 999)
                if best[k] == nil || candidate.confidence > best[k]!.confidence { best[k] = (value, candidate.confidence) }
            }
        }
        return best.keys.sorted().map { [boxes[$0].cardNumber, boxes[$0].row, best[$0]!.value] }
    }

    /// One cell's picture. `kind` is "total", "marks" or "context".
    func crop(card: Int, row: Int, kind: String = "total") async throws -> CropResult {
        try await call("crop", params: ["cardNumber": card, "row": row, "kind": kind] as [String: Any])
    }

    func export(_ input: [String: Any]) async throws -> ExportResult {
        try await call("export", params: input)
    }

    /// Let go of a scan's crops.
    func reset() async {
        let _: EngineAck? = try? await call("reset", params: [String: String]())
    }

    // MARK: - The bridge

    private var progressObserver: ((EngineProgress) -> Void)?

    /// The readers' share of the work: after the pages, before the scan is handed over.
    func readersProgress(_ done: Int, of total: Int, stage: String = "readers") {
        let update = EngineProgress(stage: stage, fraction: Double(done) / Double(max(1, total)),
                                    pageNumber: done, total: total)
        progress = update
        progressObserver?(update)
    }

    func call<T: Decodable>(_ method: String, params: Any) async throws -> T {
        await waitForLoad()

        let id = nextID
        nextID += 1

        let body: [String: Any] = ["id": id, "method": method, "params": params]
        guard
            let json = try? JSONSerialization.data(withJSONObject: body),
            let text = String(data: json, encoding: .utf8),
            let literal = try? JSONSerialization.data(withJSONObject: [text]),
            let quoted = String(data: literal, encoding: .utf8)
        else { throw EngineError.failed("could not encode the request") }

        // `quoted` is a one-element JSON array, so dropping the brackets leaves
        // a correctly escaped JavaScript string literal. Hand-escaping this is
        // how injection bugs are written.
        let argument = String(quoted.dropFirst().dropLast())

        let data: Data = try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            webView.evaluateJavaScript("window.tally.dispatch(\(argument))") { [weak self] _, error in
                guard let error else { return }
                Task { @MainActor in
                    self?.pending.removeValue(forKey: id)?.resume(throwing: error)
                }
            }
        }

        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw EngineError.failed("the reader sent back something unexpected: \(error)")
        }
    }
}

// MARK: -

extension Engine: WKScriptMessageHandler {
    func userContentController(
        _ controller: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let body = message.body as? String, let data = body.data(using: .utf8) else { return }
        receive(data)
    }

    private func receive(_ data: Data) {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }

        if let event = object["event"] as? String {
            switch event {
            case "loaded":
                loaded = true
                for continuation in loadedContinuations { continuation.resume() }
                loadedContinuations.removeAll()
            case "progress":
                let update = EngineProgress(
                    stage: object["stage"] as? String ?? "reading",
                    fraction: object["fraction"] as? Double ?? 0,
                    pageNumber: object["pageNumber"] as? Int,
                    total: object["total"] as? Int
                )
                progress = update
                progressObserver?(update)
            default:
                break
            }
            return
        }

        guard let id = object["id"] as? Int, let continuation = pending.removeValue(forKey: id) else { return }

        if object["ok"] as? Bool == true {
            let result = object["result"] ?? [String: Any]()
            if let encoded = try? JSONSerialization.data(withJSONObject: result) {
                continuation.resume(returning: encoded)
            } else {
                continuation.resume(throwing: EngineError.failed("could not read the reply"))
            }
        } else {
            continuation.resume(throwing: EngineError.failed(object["error"] as? String ?? "the reader failed"))
        }
    }
}

extension Engine: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        // Our own bundle and nothing else. "The scan never leaves the device"
        // is the tool's first promise, and this is the line where it would
        // break -- a stray link, an injected script, a typo in a future
        // version. Refused rather than quietly loaded.
        let scheme = navigationAction.request.url?.scheme
        decisionHandler(scheme == WebAssetSchemeHandler.scheme ? .allow : .cancel)
    }
}

// MARK: - The crops, kept and fetched ahead

/// The pictures screen 6 reads from, held in memory and fetched before they are
/// asked for.
///
/// A crop is cheap and a long way away: JavaScript cuts the row out of the page
/// it is still holding, encodes a PNG and posts it back as base64, and the app
/// then decodes it twice. None of that is slow on its own. Done on arrival it
/// was all in front of the tap, three times over -- the box, the row strip and
/// the marks were awaited one after another -- so every "Next" on a screen
/// somebody works for an hour spent a white card and a spinner before it showed
/// anything. That, and not the reading, is what made the app feel slow.
///
/// So the work moves behind the tap. The cell on screen is fetched, and the
/// next few are fetched after it while the reviewer is still reading this one.
/// Advancing then hits memory and paints in the same frame.
@MainActor
final class CropCache {

    struct Key: Hashable {
        let card: Int
        let row: Int
        /// "total" | "context" | "marks", as `crop` in src/engine.ts names them.
        let kind: String
    }

    private let engine: Engine

    private var images: [Key: UIImage] = [:]
    /// Insertion order, oldest first. A decoded crop is a bitmap and an event is
    /// hundreds of cells, so this is bounded rather than left to grow into the
    /// second copy of the scan the engine went to some trouble not to keep.
    private var order: [Key] = []
    private var inFlight: [Key: Task<UIImage?, Never>] = [:]

    /// Comfortably more than the window that is prefetched, and far short of an
    /// event.
    private let limit = 48

    /// Bumped by `clear`. A fetch already in the air when the scan goes belongs
    /// to a card that is no longer loaded, and must not land in the cache the
    /// next scan will read from.
    private var generation = 0

    init(engine: Engine) { self.engine = engine }

    /// What is in memory now, for a caller that cannot wait -- which is the
    /// checking screen's body, every frame.
    func cached(_ key: Key) -> UIImage? { images[key] }

    /// The picture, from memory if it is there and from the engine if it is not.
    ///
    /// Two callers wanting the same crop share one round trip: the screen asks
    /// for the cell it is showing at the same moment the prefetch the previous
    /// cell started is still in the air, and that is the common case rather than
    /// a race worth ignoring.
    func image(_ key: Key) async -> UIImage? {
        if let hit = images[key] { return hit }
        if let running = inFlight[key] { return await running.value }

        let era = generation
        let task = Task<UIImage?, Never> { [engine] in
            guard let result = try? await engine.crop(card: key.card, row: key.row, kind: key.kind) else { return nil }
            let png = result.png
            // Base64, the PNG decode, and the bitmap the renderer actually
            // draws, all off the main thread. Left alone, the last of those
            // three happens on the first frame the picture is on screen, which
            // is the one frame that must not drop.
            return await Task.detached(priority: .userInitiated) {
                guard let data = Data(base64Encoded: png), let image = UIImage(data: data) else { return nil }
                return image.preparingForDisplay() ?? image
            }.value
        }

        inFlight[key] = task
        let image = await task.value
        inFlight.removeValue(forKey: key)
        if let image, era == generation { store(key, image) }
        return image
    }

    /// The picture, or nothing where this cell has none to show. Saves the
    /// caller a branch around three parallel fetches.
    func image(_ key: Key, when needed: Bool) async -> UIImage? {
        needed ? await image(key) : nil
    }

    /// Fetch ahead and do not wait. Anything already held or already asked for
    /// falls straight through `image`.
    func prefetch(_ keys: [Key]) {
        for key in keys where images[key] == nil && inFlight[key] == nil {
            Task { _ = await image(key) }
        }
    }

    /// The crops belong to one scan and nothing in them outlives it. Same
    /// promise as the one on every screen: the pictures stay in memory and go
    /// when the event does.
    func clear() {
        generation += 1
        for task in inFlight.values { task.cancel() }
        inFlight = [:]
        images = [:]
        order = []
    }

    private func store(_ key: Key, _ image: UIImage) {
        if images[key] == nil { order.append(key) }
        images[key] = image
        while order.count > limit {
            images.removeValue(forKey: order.removeFirst())
        }
    }
}

// MARK: -

/// Plants the engine's web view in the window so WebKit does not throttle it.
private struct EngineHost: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}
