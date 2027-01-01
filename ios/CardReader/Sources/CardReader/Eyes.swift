// The picture half of the readers on Apple's Neural Engine, which does not heat the phone as the graphics chip does.
// Two Core ML files, one for each half of its 24 layers, with the model's own weights in them (ios/make-eyes.py). A
// reader's add-ons are handed over with every picture, so that the chip is set up once for all nine.
import CoreML
import Foundation
import MLX

final class Eyes {
    /// How many pieces of 14 x 14 a picture may have: each has its own function in the files.
    static let pieces = [640, 1040, 2240]
    private static let rank = 64
    fileprivate static let hidden = 1536

    private let files: [URL]
    private var halves: [Int: [MLModel]] = [:]
    private var addOns: [[String: MLFeatureValue]] = [[:], [:]]
    private var turns: [String: [String: MLFeatureValue]] = [:]

    init(_ folder: URL) { files = ["eyes-a", "eyes-b"].map { folder.appendingPathComponent($0 + ".mlmodelc") } }

    /// The set size for a picture of `squares` squares (four pieces each).
    static func size(for squares: Int) -> Int? { pieces.first { $0 >= squares * 4 } }

    /// Loaded when a picture of this size first comes. The first time on a phone this takes about half a minute, for iOS makes the files ready for its chip and keeps that.
    func ready(_ n: Int) throws -> [MLModel] {
        if let h = halves[n] { return h }
        let c = MLModelConfiguration(); c.computeUnits = .cpuAndNeuralEngine
        guard #available(iOS 18, macOS 15, *) else { throw ReaderError.message("the Neural Engine files need iOS 18") }
        c.functionName = "p\(n)"
        let h = try files.map { try MLModel(contentsOf: $0, configuration: c) }
        halves[n] = h
        return h
    }

    /// Room the chip can read without copying it: the add-ons are 66 MB, and go with every picture.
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
            let base = bytes.baseAddress!, step = (shape.count > 1 ? strides.dropLast().reversed().first { $0 > 1 } ?? wide : wide)
            from.withUnsafeBytes { f in for r in 0 ..< high { memcpy(base + r * max(step, wide) * 2, f.baseAddress! + r * wide * 2, wide * 2) } }
        }
        return MLFeatureValue(multiArray: to)
    }

    /// The reader's changes to the layers of this half, each scaled by its share; two readers averaged are both at once.
    func use(_ parts: [String: [(a: MLXArray, b: MLXArray, share: Float)]]) throws {
        var now: [[String: MLFeatureValue]] = [[:], [:]]
        func put(_ layer: String, _ name: String, half: Int, sizes: (Int, Int)) throws {
            let p = parts["vision_tower." + layer] ?? [], r = p.reduce(0) { $0 + $1.a.dim(0) }
            guard r <= Self.rank else { throw ReaderError.message("more than \(Self.rank) add-ons wide") }
            let a = concatenated(p.map { $0.a.asType(.float32) * $0.share } + [MLXArray.zeros([Self.rank - r, sizes.0])], axis: 0)
            let b = concatenated(p.map { $0.b.asType(.float32) } + [MLXArray.zeros([sizes.1, Self.rank - r])], axis: 1)
            now[half][name + "_a"] = try Self.given(a, [1, 1, Self.rank, sizes.0])
            now[half][name + "_b"] = try Self.given(b, [1, 1, sizes.1, Self.rank])
        }
        for i in 0 ..< 24 {
            for (m, n, sizes) in [("attn.qkv", "qkv", (1024, 3072)), ("attn.proj", "proj", (1024, 1024)), ("mlp.gate_proj", "gate_proj", (1024, 4096)), ("mlp.up_proj", "up_proj", (1024, 4096)), ("mlp.down_proj", "down_proj", (4096, 1024))] {
                try put("blocks.\(i).\(m)", "l\(i)_\(n)", half: i / 12, sizes: sizes)
            }
        }
        for (n, sizes) in [("proj", (1536, 1536)), ("gate_proj", (1536, 4608)), ("up_proj", (1536, 4608)), ("down_proj", (4608, 1536))] { try put("merger.\(n)", "merger_\(n)", half: 1, sizes: sizes) }
        addOns = now
    }

    /// A picture ready to be looked at: nothing of MLX is in it, so that another thread may do the looking.
    struct Asked: @unchecked Sendable {
        fileprivate let halves: [MLModel], given: [[String: MLFeatureValue]], picture: MLFeatureValue
        let squares: Int
    }

    /// `pieces` and `turns` are of the whole picture, `squares` the ones it is shown.
    func ask(_ pieces: MLXArray, squares: [Int32], turns: (MLXArray, MLXArray)) throws -> Asked {
        let n = squares.count * 4, kept = MLXArray(squares.flatMap { k in (0 ..< 4).map { k * 4 + $0 } })
        guard Self.pieces.contains(n) else { throw ReaderError.message("no eyes for \(n) pieces") }
        let side = { (x: MLXArray, wide: Int) in try Self.given(x[kept].reshaped(n, wide).T, [1, wide, 1, n]) }
        let place = ["cos": try side(turns.0, 64), "sin": try side(turns.1, 64)]
        return Asked(halves: try ready(n), given: addOns.map { $0.merging(place) { $1 } }, picture: try side(pieces, 1176), squares: squares.count)
    }

    /// What the text half is told about the picture, a row for each square.
    static func look(_ asked: Asked) throws -> [Float16] {
        var x = asked.picture
        for (half, given) in zip(asked.halves, asked.given) { x = try half.prediction(from: MLDictionaryFeatureProvider(dictionary: given.merging(["x": x]) { $1 })).featureValue(for: "out")! }
        let b = x.multiArrayValue!, many = asked.squares
        var out = [Float16](repeating: 0, count: hidden * many)
        b.withUnsafeBytes { from in
            let base = from.bindMemory(to: Float16.self), st = b.strides.map(\.intValue)
            for r in 0 ..< hidden { for i in 0 ..< many { out[i * hidden + r] = base[r * st[1] + i * st[3]] } }
        }
        return out
    }

    /// Several pictures, looked at one after the other on a thread of their own while the graphics chip works on the text of the ones before.
    final class Looking: @unchecked Sendable {
        private let lock = NSCondition()
        private var seen: [Result<[Float16], Error>] = [], over = false
        private(set) var took = 0.0

        init(_ all: [Asked]) {
            DispatchQueue.global(qos: .userInitiated).async {
                for a in all {
                    if self.lock.withLock({ self.over }) { return }
                    let t = Date(), r = Result { try Eyes.look(a) }
                    self.lock.withLock { self.took -= t.timeIntervalSinceNow; self.seen.append(r); self.lock.broadcast() }
                }
            }
        }

        /// The `i`th picture's, when it is there.
        func seen(_ i: Int) throws -> MLXArray {
            let r = lock.withLock { () -> Result<[Float16], Error> in while seen.count <= i { lock.wait() }; return seen[i] }
            let v = try r.get()
            return MLXArray(v, [v.count / Eyes.hidden, Eyes.hidden])
        }

        /// The rest need not be looked at.
        func stop() { lock.withLock { over = true } }
    }
}
