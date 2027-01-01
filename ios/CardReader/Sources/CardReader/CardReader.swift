import Foundation
import MLX
import MLXNN

/// A trained layer's own weights plus the add-ons of the reader in use. The sum is done in full precision and
/// rounded back once, as when the readers were trained and tested.
final class AddOnLinear: Linear {
    /// The add-ons side by side, each column with its share, so that several cost one step and not one each.
    var addOn: (a: MLXArray, b: MLXArray, shares: MLXArray)?

    override func callAsFunction(_ x: MLXArray) -> MLXArray {
        let y = super.callAsFunction(x)
        guard let addOn else { return y }
        let small = matmul(x.asType(.float32), addOn.a.asType(.float32)) * addOn.shares
        return addMM(y.asType(.float32), small, addOn.b.asType(.float32)).asType(y.dtype)
    }
}

/// What never changes between pictures: the question in the model's own numbers, the brightness table, the text of each number.
struct Fixed: Decodable {
    let prompts: [String: [Int32]]
    let table: [[Float]]
    let ends: [Int]
    let pieces: [String]
    let special: [Int]
}

/// One reader's changes to the model, by layer.
public struct AddOn {
    let layers: [String: (a: MLXArray, b: MLXArray)]
    let scale: Float

    /// Reads a trained add-on. `half`: kept in 16 bits, as it ships.
    public init(folder: URL, half: Bool) throws {
        let config = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("adapter_config.json"))) as! [String: Any]
        scale = Float((config["lora_alpha"] as! NSNumber).doubleValue / (config["r"] as! NSNumber).doubleValue)
        var found: [String: [String: MLXArray]] = [:]
        for (key, value) in try loadArrays(url: folder.appendingPathComponent("adapter_model.safetensors")) {
            let side = key.contains(".lora_A.") ? "a" : "b"
            let name = key.replacingOccurrences(of: "base_model.model.model.", with: "")
                .replacingOccurrences(of: ".lora_A.weight", with: "").replacingOccurrences(of: ".lora_B.weight", with: "")
            let path = name.hasPrefix("visual.") ? "vision_tower." + name.dropFirst(7) : "language_model.model." + name.dropFirst("language_model.".count)
            found[path, default: [:]][side] = half ? value.asType(.float16) : value
        }
        layers = found.mapValues { ($0["a"]!, $0["b"]!) }
    }
}

public struct Answer { public let text: String, tokens: [Int], sure: Double }

public enum ReaderError: Error { case message(String), stopped }

public final class CardReader {
    let model = CardModel()
    let fixed: Fixed
    private var layers: [String: AddOnLinear] = [:]
    /// Asked before every piece of work for the graphics chip; false makes `use` and `read` throw `ReaderError.stopped`.
    public var mayGoOn: () -> Bool = { true }
    /// Pieces of work the chip has waiting at most, besides the one it is at. 1 is a fifth faster than 0, where each is
    /// waited for, and takes up to 0.5 GB more memory; 2 is no faster than 1. The answers are the same.
    public var waiting = 0

    // Without `withError` a failure in MLX (no memory, or the graphics chip refused) would close the app; with it, it is thrown.

    public init(model folder: URL, fixed file: URL) throws {
        Memory.cacheLimit = 256 << 20   // spare memory kept for the next picture, no more than this
        fixed = try JSONDecoder().decode(Fixed.self, from: Data(contentsOf: file))
        let weights = CardModel.named(try loadArrays(url: folder.appendingPathComponent("model.safetensors")))
        try model.update(parameters: ModuleParameters.unflattened(weights), verify: [.all])
        var swapped: [(String, Module)] = []
        for (path, module) in model.leafModules().flattened() where !path.hasSuffix("lm_head") {
            guard let linear = module as? Linear else { continue }
            let layer = AddOnLinear(weight: linear.weight, bias: linear.bias)
            layers[path] = layer
            swapped.append((path, layer))
        }
        model.update(modules: ModuleChildren.unflattened(swapped))
        model.train(false)
        try withError { eval(model) }
    }

    /// Puts a reader's add-ons in, each with its share (an averaged reader is several at once); none: the plain model.
    public func use(_ addOns: [(AddOn, share: Float)]) throws {
        var parts: [String: [(a: MLXArray, b: MLXArray, share: Float)]] = [:]
        for (addOn, share) in addOns {
            for (path, w) in addOn.layers {
                guard layers[path] != nil else { throw ReaderError.message("no layer \(path)") }
                parts[path, default: []].append((w.a.T, w.b.T, addOn.scale * share))
            }
        }
        for (path, layer) in layers {
            layer.addOn = parts[path].map { p in
                (contiguous(concatenated(p.map { $0.a }, axis: 1)), contiguous(concatenated(p.map { $0.b }, axis: 0)),
                 MLXArray(p.flatMap { Array(repeating: $0.share, count: $0.a.dim(1)) }))
            }
        }
        guard mayGoOn() else { throw ReaderError.stopped }
        try withError { eval(layers.values.compactMap { $0.addOn }.flatMap { [$0.a, $0.b, $0.shares] }) }
    }

    /// The picture as the model takes it: brightness scaled, in 14 x 14 pieces, four by four together. Our pictures already have sizes it takes unchanged.
    public func input(_ gray: [UInt8], width: Int, height: Int) -> MLXArray {
        let table = MLXArray(fixed.table.flatMap { $0 }, [256, 3])
        let p = 14, m = 2, gh = height / p, gw = width / p
        let picture = table[MLXArray(gray, [height, width]).asType(.int32)]            // h, w, 3
        let pieces = picture.reshaped(gh / m, m, p, gw / m, m, p, 3).transposed(0, 3, 1, 4, 6, 2, 5)
            .reshaped(gh * gw, 3, 1, p, p)
        return broadcast(pieces, to: [gh * gw, 3, 2, p, p]).reshaped(gh * gw, 3 * 2 * p * p)
    }

    public func read(_ gray: [UInt8], width: Int, height: Int, most: Int = 8) throws -> Answer {
        guard let prompt = fixed.prompts["\(width)x\(height)"] else { throw ReaderError.message("no question for \(width)x\(height)") }
        do { return try readNow(prompt, gray, width: width, height: height, most: most) } catch { letGo(); throw error }
    }

    /// Waits for what the chip still has in hand and forgets how it ended. iOS refuses work that is waiting when the app
    /// leaves the screen, and MLX keeps that refusal for whoever asks next, which would fail the next picture too.
    private func letGo() {
        try? withError { Stream.defaultStream(.gpu).synchronize() }
    }

    private func readNow(_ prompt: [Int32], _ gray: [UInt8], width: Int, height: Int, most: Int) throws -> Answer {
        try withError { failure in
            // The chip is given the next layer while it works on this one, so it never stands still waiting to be asked. Not
            // all of them at once (`waiting`): every layer in hand holds memory.
            var inHand: [[MLXArray]] = []
            return try read(prompt, input(gray, width: width, height: height), gh: height / 14, gw: width / 14, most: most) { (work: MLXArray...) in
                guard self.mayGoOn() else { throw ReaderError.stopped }
                asyncEval(work)
                inHand.append(work)
                if inHand.count > self.waiting { eval(inHand.removeFirst()) }
                try failure.check()
            }
        }
    }

    private func read(_ prompt: [Int32], _ pieces: MLXArray, gh: Int, gw: Int, most: Int, step: Step) throws -> Answer {
        let memo = Memo()
        var (out, place) = try model.start(prompt: prompt, pieces: pieces, gh: gh, gw: gw, memo: memo, step: step)
        var tokens: [Int] = [], sure = 0.0
        while true {
            let scores = logSoftmax(out.asType(.float32), axis: -1)
            let best = argMax(scores, axis: -1)
            let value = scores[best]
            try step(best, value)
            let token = best.item(Int.self)
            tokens.append(token)
            sure += Double(value.item(Float.self))
            if fixed.ends.contains(token) || tokens.count >= most { break }
            out = try model.next(Int32(token), place: place, memo: memo, step: step)
            place += 1
        }
        return Answer(text: words(tokens), tokens: tokens, sure: exp(sure))
    }

    func words(_ tokens: [Int]) -> String {
        var bytes: [UInt8] = []
        for t in tokens where !fixed.special.contains(t) {
            let hex = Array(fixed.pieces[t].utf8)
            for i in stride(from: 0, to: hex.count, by: 2) { bytes.append(UInt8(String(decoding: hex[i ..< i + 2], as: UTF8.self), radix: 16)!) }
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}
