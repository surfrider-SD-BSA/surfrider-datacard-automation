// The picture half of a reader on Apple's Neural Engine instead of the graphics chip.
import CoreML
import Foundation
import MLX

final class Eyes {
    private let halves: [Int: [MLModel]]
    var took = 0.0, pictures = 0

    /// `files`: for each number of pieces, the two halves, compiled.
    init(_ files: [Int: [URL]]) throws {
        let c = MLModelConfiguration(); c.computeUnits = .cpuAndNeuralEngine
        halves = try files.mapValues { try $0.map { try MLModel(contentsOf: $0, configuration: c) } }
    }

    /// The sizes it can be shown, in squares, smallest first.
    var sizes: [Int] { halves.keys.map { $0 / 4 }.sorted() }

    func see(_ pieces: MLXArray, squares: [Int32], turns: (MLXArray, MLXArray)) throws -> MLXArray {
        let n = squares.count * 4, kept = MLXArray(squares.flatMap { k in (0 ..< 4).map { k * 4 + $0 } })
        guard let two = halves[n] else { throw ReaderError.message("no eyes for \(n) pieces") }
        func array(_ x: MLXArray, _ wide: Int) throws -> MLMultiArray {   // pieces x wide, as 1 x wide x 1 x pieces
            let v = contiguous(x[kept].reshaped(n, wide).T.asType(.float16)).asArray(Float16.self), m = try MLMultiArray(shape: [1, NSNumber(value: wide), 1, NSNumber(value: n)], dataType: .float16)
            m.withUnsafeMutableBytes { to, strides in
                let base = to.bindMemory(to: Float16.self)
                for r in 0 ..< wide { for i in 0 ..< n { base[r * strides[1] + i * strides[3]] = v[r * n + i] } }
            }
            return m
        }
        let c = try array(turns.0, 64), s = try array(turns.1, 64), x = try array(pieces, 1176), t = Date()
        let a = try two[0].prediction(from: MLDictionaryFeatureProvider(dictionary: ["x": x, "cos": c, "sin": s])).featureValue(for: "out")!
        let b = try two[1].prediction(from: MLDictionaryFeatureProvider(dictionary: ["x": a, "cos": MLFeatureValue(multiArray: c), "sin": MLFeatureValue(multiArray: s)])).featureValue(for: "out")!.multiArrayValue!
        took -= t.timeIntervalSinceNow; pictures += 1
        let many = n / 4
        var out = [Float16](repeating: 0, count: 1536 * many)
        b.withUnsafeBytes { from in
            let base = from.bindMemory(to: Float16.self), st = b.strides.map(\.intValue)
            for r in 0 ..< 1536 { for i in 0 ..< many { out[i * 1536 + r] = base[r * st[1] + i * st[3]] } }
        }
        return MLXArray(out, [many, 1536])
    }
}
