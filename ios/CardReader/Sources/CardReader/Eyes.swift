// The readers on Apple's Neural Engine, which does not heat the phone as the graphics chip does. Eight Core ML files, four
// for the picture half and four for the text half, with the model's own weights in them (ios/make-eyes.py). A reader's
// add-ons are handed over with every picture, so that the chip is set up once for all ten.
//
// The text half takes a set number of words, 192 or 320. What room the picture and the question leave is used for the words
// that may come next, each looking only at the picture, the question and the word before it, so that one look gives what
// would otherwise be written a word at a time: the same sums, only done at once. In the small size that is each digit, and
// nine answers in ten have no more than one; in the large one every number of one and two digits.
import CoreML
import Foundation
import MLX

final class Eyes {
    /// How many pieces of 14 x 14 a picture may have: each has its own function in the files. Larger ones are for the graphics chip.
    static let pieces = [448, 640, 768, 1040]
    private static let words = [192, 320], rank = 64, hidden = 1536, layers = 16, hide = Float16(-30_000)

    /// The picture half, 6 layers a file, and the text half, 4 a file.
    private let files: [URL]
    private static let eyes = 0 ..< 4, text = 4 ..< 8
    private var loaded: [String: MLModel] = [:]
    private(set) var loads = (files: 0, seconds: 0.0)
    private var addOns: [[String: MLFeatureValue]] = []
    private var spare: [Int: [[String: MLMultiArray]]] = [:]   // room for what the text half is given, by its size, written anew for each look

    init(_ folder: URL) { files = ["eyes", "text"].flatMap { half in "abcd".map { "\(half)-\($0)" } }.map { folder.appendingPathComponent($0 + ".mlmodelc") } }

    /// The sizes in use for pictures of `whole` squares (four pieces each), blank paper and all. Not every one that would
    /// do: each takes memory. The blank paper left out, all of them are of use; the tallies nearly all fit the smallest.
    private static func sizes(of whole: Int, _ look: CardReader.Look = .whole) -> [Int] { whole * 4 <= 640 || look == .noPaper ? [448, 640] : look == .unsureAgain ? pieces : [640, 768, 1040] }

    /// The set size for `squares` squares of a picture that has `whole`.
    static func size(for squares: Int, of whole: Int, _ look: CardReader.Look = .whole) -> Int? { (sizes(of: whole, look) + sizes(of: whole)).first { $0 >= squares * 4 } }

    // MARK: The files

    private func model(_ file: Int, _ size: Int) throws -> MLModel {
        let name = "p\(size)", key = "\(file)\(name)"
        if let m = loaded[key] { return m }
        guard #available(iOS 18, macOS 15, *) else { throw ReaderError.message("the Neural Engine files need iOS 18") }
        let c = MLModelConfiguration()
        c.computeUnits = .cpuAndNeuralEngine
        c.functionName = name
        let began = Date(), m = try MLModel(contentsOf: files[file], configuration: c)
        loads = (loads.files + 1, loads.seconds - began.timeIntervalSinceNow)
        loaded[key] = m
        return m
    }

    /// The first time after the app is put on a phone, iOS makes each file ready for its chip, which takes minutes in all; it keeps that, and loading takes no time from then on.
    func ready(_ told: (String, Double) throws -> Void = { _, _ in }) throws {
        for (file, size) in Self.pieces.flatMap({ n in Self.eyes.map { ($0, n) } }) + Self.words.flatMap { n in Self.text.map { ($0, n) } } {
            let t = Date()
            _ = try model(file, size)
            loaded = [:]
            try told("\(files[file].deletingPathExtension().lastPathComponent) for \(size)", -t.timeIntervalSinceNow)
        }
    }

    /// Each loaded file holds 0.1 GB of the phone's memory, which is not in the app's own count: the sizes not in use are let go of.
    func only(for whole: Int, _ look: CardReader.Look) { for n in Self.pieces where !Self.sizes(of: whole, look).contains(n) { for f in Self.eyes { loaded["\(f)p\(n)"] = nil } } }

    func letGo() { loaded = [:]; addOns = [] }

    // MARK: What they are given

    /// Room the chip can read without copying it: the add-ons are 130 MB, and go with every picture.
    private static func room(_ shape: [Int]) throws -> MLMultiArray {
        var buffer: CVPixelBuffer?
        let wide = shape.last!, high = shape.dropLast().reduce(1, *)
        CVPixelBufferCreate(nil, wide, high, kCVPixelFormatType_OneComponent16Half, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
        guard let buffer else { throw ReaderError.message("no room for \(shape)") }
        return MLMultiArray(pixelBuffer: buffer, shape: shape.map { NSNumber(value: $0) })
    }

    /// `x`: high x wide, into the last two sides of `shape`.
    private static func given(_ x: MLXArray, _ shape: [Int]) throws -> MLFeatureValue {
        let to = try room(shape), wide = shape.last!, high = shape.dropLast().reduce(1, *), from = contiguous(x.asType(.float16)).asArray(Float16.self)
        guard from.count == wide * high else { throw ReaderError.message("\(x.shape) is not \(shape)") }
        to.withUnsafeMutableBytes { bytes, strides in
            // Rows of a pixel buffer may have spare room at their ends.
            let base = bytes.baseAddress!, step = max(strides.dropLast().reversed().first { $0 > 1 } ?? wide, wide)
            from.withUnsafeBytes { f in for r in 0 ..< high { memcpy(base + r * step * 2, f.baseAddress! + r * wide * 2, wide * 2) } }
        }
        return MLFeatureValue(multiArray: to)
    }

    /// The reader's changes to the layers, each scaled by its share; two readers averaged are both at once.
    func use(_ parts: [String: [(a: MLXArray, b: MLXArray, share: Float)]]) throws {
        var now = files.map { _ in [String: MLFeatureValue]() }
        /// The add-ons of one block of the model, side by side as in the files.
        func put(_ block: String, file: Int, _ layers: [(name: String, sizes: (Int, Int), heads: Int)]) throws {
            var across: [MLXArray] = [], down: [MLXArray] = []
            for (name, sizes, heads) in layers {
                let p = parts[name] ?? [], r = p.reduce(0) { $0 + $1.a.dim(0) }
                guard r <= Self.rank else { throw ReaderError.message("more than \(Self.rank) add-ons wide") }
                across.append(concatenated(p.map { $0.a.asType(.float32) * $0.share } + [MLXArray.zeros([Self.rank - r, sizes.0])], axis: 0))
                var b = concatenated(p.map { $0.b.asType(.float32) } + [MLXArray.zeros([sizes.1, Self.rank - r])], axis: 1)
                if heads > 0 { b = b.reshaped(heads, 64, 2, -1).transposed(0, 2, 1, 3).reshaped(b.shape) }   // each head's even places, then its odd ones, as in the files
                down.append(b)
            }
            now[file][block + "_a"] = try Self.given(concatenated(across, axis: 1), [1, 1, Self.rank, layers.reduce(0) { $0 + $1.sizes.0 }])
            now[file][block + "_b"] = try Self.given(concatenated(down, axis: 0), [1, 1, layers.reduce(0) { $0 + $1.sizes.1 }, Self.rank])
        }
        for i in 0 ..< 24 {
            try put("l\(i)", file: i / 6, [("attn.qkv", (1024, 3072)), ("attn.proj", (1024, 1024)), ("mlp.gate_proj", (1024, 4096)), ("mlp.up_proj", (1024, 4096)), ("mlp.down_proj", (4096, 1024))].map { ("vision_tower.blocks.\(i).\($0)", $1, 0) })
        }
        try put("merger", file: Self.eyes.last!, [("proj", (1536, 1536)), ("gate_proj", (1536, 4608)), ("up_proj", (1536, 4608)), ("down_proj", (4608, 1536))].map { ("vision_tower.merger.\($0)", $1, 0) })
        for i in 0 ..< Self.layers {
            try put("l\(i)", file: Self.text.first! + i / 4, [("self_attn.q_proj", (1536, 2048), 16), ("self_attn.k_proj", (1536, 1024), 8), ("self_attn.v_proj", (1536, 1024), 0), ("self_attn.o_proj", (2048, 1536), 0), ("mlp.gate_up_proj", (1536, 9216), 0), ("mlp.down_proj", (4608, 1536), 0)].map { ("language_model.model.layers.\(i).\($0)", $1, $2) })
        }
        addOns = now
    }

    private func run(_ file: Int, _ size: Int, _ given: [String: MLFeatureValue]) throws -> MLFeatureValue {
        try model(file, size).prediction(from: MLDictionaryFeatureProvider(dictionary: addOns[file].merging(given) { $1 })).featureValue(for: "out")!
    }

    /// From file to file, each given what the last one made.
    private func through(_ part: Range<Int>, _ size: Int, _ given: [String: MLFeatureValue]) throws -> MLMultiArray {
        try part.reduce(into: given) { g, file in g["x"] = try run(file, size, g) }["x"]!.multiArrayValue!
    }

    // MARK: Looking

    // Only `look` and `read` use the chip, and they ask nothing of MLX: they run on a queue of their own (`Chip`), while the
    // next picture is made ready and the last answer is written. The chip would stand still meanwhile.

    /// A picture as the files take it.
    struct Picture { let pieces: Int, x: MLFeatureValue, place: [String: MLFeatureValue] }

    /// `pieces` and `turns` are of the whole picture, `squares` the ones it is shown.
    func picture(_ pieces: MLXArray, squares: [Int32], turns: (MLXArray, MLXArray)) throws -> Picture {
        let n = squares.count * 4, kept = MLXArray(squares.flatMap { k in (0 ..< 4).map { k * 4 + $0 } })
        guard Self.pieces.contains(n) else { throw ReaderError.message("the Neural Engine does not take \(n) pieces") }
        let side = { (x: MLXArray, wide: Int) in try Self.given(x[kept].reshaped(n, wide).T, [1, wide, 1, n]) }
        return try Picture(pieces: n, x: side(pieces, 1176), place: ["cos": side(turns.0, 64), "sin": side(turns.1, 64)])
    }

    /// The picture as the text half takes it, a word for each square.
    func look(_ p: Picture) throws -> MLMultiArray {
        try through(Self.eyes, p.pieces, p.place.merging(["x": p.x]) { $1 })
    }

    /// A word for the text half: the question's and the answer's by their own numbers, the picture's from `look`. `place`: where it is in time, down and across.
    struct Word { let what: [Float16], place: (Int32, Int32, Int32) }

    /// A look at some words, all but the picture's own written down. Give it back (`done`) for its room to be used again.
    struct Ask { let squares: Range<Int>, words: Int; fileprivate let size: Int, room: [String: MLMultiArray] }
    func done(_ ask: Ask) { spare[ask.size, default: []].append(ask.room) }

    /// How the last of `words` is seen after all of them, and each of `after` (a word, and which one it comes behind: -1 is the last of `words`, others come before it in `after`).
    func ask(_ words: [Word], squares: Range<Int>, after: [(word: Word, behind: Int)]) throws -> Ask {
        let all = words + after.map { $0.word }
        guard let n = Self.words.first(where: { $0 >= all.count }) else { throw ReaderError.message("\(all.count) words are too many") }
        let room = try spare[n]?.popLast() ?? ["x": Self.room([1, Self.hidden, 1, n]), "cos": Self.room([1, 64, 1, n]), "sin": Self.room([1, 64, 1, n]), "mask": Self.room([1, n, 1, n])]
        room["x"]!.withUnsafeMutableBytes { to, st in
            let x = to.bindMemory(to: Float16.self)
            // Places left over hold a word too, for the sums there must come out; nothing looks at them.
            for i in 0 ..< n where !squares.contains(i) { let w = all[min(i, all.count - 1)].what; for r in 0 ..< Self.hidden { x[r * st[1] + i * st[3]] = w[r] } }
        }
        for (name, turn) in [("cos", { cos($0) }), ("sin", { sin($0) })] as [(String, (Float) -> Float)] {
            room[name]!.withUnsafeMutableBytes { to, st in
                let c = to.bindMemory(to: Float16.self)
                for i in 0 ..< n {
                    let p = all[min(i, all.count - 1)].place
                    for j in 0 ..< 64 { c[j * st[1] + i * st[3]] = Float16(turn(Float(j < 16 ? p.0 : j < 40 ? p.1 : p.2) * Self.speeds[j])) }
                }
            }
        }
        room["mask"]!.withUnsafeMutableBytes { to, st in
            let m = to.bindMemory(to: Float16.self)
            for i in 0 ..< n {
                // What word i may look at, downwards.
                if i < words.count { for j in 0 ..< n { m[j * st[1] + i * st[3]] = j <= i ? 0 : Self.hide } } else {
                    let before = i < all.count ? words.count + after[i - words.count].behind : -1
                    for j in 0 ..< n { m[j * st[1] + i * st[3]] = before >= 0 ? m[j * st[1] + before * st[3]] : Self.hide }
                    m[i * st[1] + i * st[3]] = 0
                }
            }
        }
        return Ask(squares: squares, words: words.count, size: n, room: room)
    }

    /// `seen`: what `look` gave.
    func read(_ seen: MLMultiArray, _ ask: Ask) throws -> MLMultiArray {
        ask.room["x"]!.withUnsafeMutableBytes { to, st in
            let x = to.bindMemory(to: Float16.self)
            seen.withUnsafeBytes { from in
                let f = from.bindMemory(to: Float16.self), fs = seen.strides.map(\.intValue)
                for r in 0 ..< Self.hidden { for i in ask.squares { x[r * st[1] + i * st[3]] = f[r * fs[1] + (i - ask.squares.lowerBound) * fs[3]] } }
            }
        }
        return try through(Self.text, ask.size, ask.room.mapValues { MLFeatureValue(multiArray: $0) })
    }

    /// From what `read` gave, the word at `i` of `after`; -1 is the last of `words`.
    static func seen(_ out: MLMultiArray, _ ask: Ask, at i: Int) -> [Float16] {
        out.withUnsafeBytes { from in
            let f = from.bindMemory(to: Float16.self), st = out.strides.map(\.intValue), at = ask.words + i
            return (0 ..< hidden).map { f[$0 * st[1] + at * st[3]] }
        }
    }
    private static let speeds = (0 ..< 64).map { 1 / pow(Float(10_000), Float($0 * 2) / 128) }

    /// How many more words fit behind these, in the large size and in the small.
    static func room(after count: Int, small: Bool = false) -> Int { (small ? words.first! : words.last!) - count }
}

/// The Neural Engine's work, a piece at a time and in order, beside the work of the thread that asks for it.
final class Chip: @unchecked Sendable {
    private let queue = DispatchQueue(label: "Neural Engine", qos: .userInitiated), lock = NSLock()
    private var seconds = 0.0
    /// Seconds it has worked so far.
    var took: Double { lock.withLock { seconds } }

    final class Job<T>: @unchecked Sendable {
        fileprivate let over = DispatchSemaphore(value: 0)
        fileprivate var result: Result<T, Error>?
        func wait() throws -> T { over.wait(); over.signal(); return try result!.get() }
    }

    func start<T>(_ work: @escaping () throws -> T) -> Job<T> {
        let job = Job<T>()
        nonisolated(unsafe) let work = work
        queue.async { [self] in
            let t = Date()
            job.result = Result { try autoreleasepool { try work() } }
            lock.withLock { seconds -= t.timeIntervalSinceNow }
            job.over.signal()
        }
        return job
    }

    /// Until all it was asked for is over.
    func finish() { queue.sync {} }
}

/// Has iOS make the Neural Engine's files in `folder` ready, if it has not yet. Takes minutes the first time, and nothing after that.
/// `told` hears what was made ready and how many seconds it took, and ends it there if it throws.
public func makeEyesReady(_ folder: URL, _ told: (String, Double) throws -> Void = { _, _ in }) throws { try Eyes(folder).ready(told) }
