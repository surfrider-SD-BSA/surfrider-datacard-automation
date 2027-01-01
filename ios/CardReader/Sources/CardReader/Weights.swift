import Foundation
import MLX

/// The model's own weights, from their files, one at a time. The large ones are in the Neural Engine's files where the
/// app has those, so that they are in the app once (ios/make-eyes.py); otherwise all are in model.safetensors.
struct Weights {
    private struct Place: Decodable { let file: String, at: Int, scales: Int, shape: [Int], heads: Int }
    private let small: [String: MLXArray]
    private var shared: [String: Place] = [:], files: [String: Data] = [:]

    init(_ folder: URL) throws {
        small = CardModel.named(try loadArrays(url: folder.appendingPathComponent("model.safetensors")))
        let list = folder.appendingPathComponent("shared.json")
        guard FileManager.default.fileExists(atPath: list.path) else { return }
        for (key, place) in try JSONDecoder().decode([String: Place].self, from: Data(contentsOf: list)) {
            shared[CardModel.named(key)] = place
            if files[place.file] == nil { files[place.file] = try Data(contentsOf: folder.appendingPathComponent(place.file), options: .alwaysMapped) }
        }
    }

    var names: [String] { Array(small.keys) + shared.keys }

    func callAsFunction(_ name: String) throws -> MLXArray {
        if let x = small[name] { return x }
        guard let p = shared[name], let file = files[p.file] else { throw ReaderError.message("no weight \(name)") }
        // In 8 bits, and what each row is to be multiplied by.
        let all = file.startIndex + p.at, by = file.startIndex + p.scales
        let x = MLXArray(file[all ..< all + p.shape.reduce(1, *)], p.shape, type: Int8.self).asType(.float32) * MLXArray(file[by ..< by + p.shape[0] * 2], [p.shape[0], 1], type: Float16.self).asType(.float32)
        // There each head's even places come first, then its odd ones.
        let own = p.heads == 0 ? x : x.reshaped(p.heads, 2, p.shape[0] / p.heads / 2, -1).transposed(0, 2, 1, 3).reshaped(p.shape)
        return own.asType(.bfloat16)   // as the model was published
    }
}
