import CoreML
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
    private let folder: URL
    /// The Neural Engine does all the layers now; the graphics chip's are not in memory then.
    private var onEngine = false
    /// The layers whose weights now hold a reader's add-ons (`fold`).
    private var folded: Set<String> = []
    /// Asked before every piece of work for the graphics chip; false makes `use` and `read` throw `ReaderError.stopped`.
    public var mayGoOn: () -> Bool = { true }
    /// Pieces of work the chip has waiting at most, besides the one it is at. 1 is a fifth faster than 0, where each is
    /// waited for, and takes little more memory; 2 is no faster than 1. The answers are the same.
    public var waiting = 0
    /// Seconds the Neural Engine has worked so far.
    public var eyesTook: Double { chip.took }
    /// How often it had to load a file for that, and the seconds that took.
    public var loads: (files: Int, seconds: Double) { model.eyes?.loads ?? (0, 0) }
    private let chip = Chip()

    // Without `withError` a failure in MLX (no memory, or the graphics chip refused) would close the app; with it, it is thrown.

    /// `eyes`: the folder with the files for the Neural Engine. Without it the graphics chip does everything.
    public init(model folder: URL, fixed file: URL, eyes: URL? = nil) throws {
        Memory.cacheLimit = 256 << 20   // spare memory kept for the next picture, no more than this
        fixed = try JSONDecoder().decode(Fixed.self, from: Data(contentsOf: file))
        self.folder = folder
        if let eyes { model.eyes = Eyes(eyes); onEngine = true }
        var swapped: [(String, Module)] = []
        for (path, module) in model.leafModules().flattened() where !path.hasSuffix("lm_head") {
            guard let linear = module as? Linear else { continue }
            let layer = AddOnLinear(weight: linear.weight, bias: linear.bias)
            layers[path] = layer
            swapped.append((path, layer))
        }
        model.update(modules: ModuleChildren.unflattened(swapped))
        model.train(false)
        let weights = try Weights(folder), names = Set(model.parameters().flattened().map { $0.0 })
        guard names == Set(weights.names) else { throw ReaderError.message("the model's files are not whole") }
        try put(names.filter { !onEngine || !Self.isLayer($0) }, from: weights)
    }

    /// Whether the Neural Engine does not take pictures of this size (`use`).
    public static func isLarge(width: Int, height: Int) -> Bool { Eyes.size(for: width * height / 784, of: width * height / 784) == nil }

    /// Whether the Neural Engine can be shown everything that is written in a picture (`Look.ink`), however large it is.
    public static func inkFits(_ gray: [UInt8], width: Int, height: Int, look: Look = .ink) -> Bool {
        let n = squares(gray, width: width, height: height, over: look.most).count, whole = width * height / 784
        return n < whole && Eyes.size(for: n, of: whole) != nil
    }

    /// The layers, which one of the two chips has; the rest, 0.4 GB, turns words into numbers and back, and stays.
    private static func isLayer(_ path: String) -> Bool { path.hasPrefix("vision_tower.") || path.hasPrefix("language_model.model.layers.") }

    /// The model's own weights into their layers, a few at a time: what is read of them is twice as much for a moment.
    private func put(_ names: Set<String>, from weights: Weights) throws {
        let all = names.sorted()
        for start in stride(from: 0, to: all.count, by: 8) {
            let now = try all[start ..< min(start + 8, all.count)].map { ($0, try weights($0)) }
            try model.update(parameters: ModuleParameters.unflattened(now), verify: [.noUnusedKeys, .shapeMismatch])
            try withError { eval(now.map { $0.1 }) }
        }
    }

    /// Large pictures are for the graphics chip alone (`Eyes.pieces`). There is not room for the layers of both chips in memory.
    private func change(toEngine: Bool) throws {
        guard toEngine != onEngine else { return }
        let seeing = model.parameters().flattened().filter { Self.isLayer($0.0) }
        if toEngine {
            // Zeros that are never made take no memory.
            model.update(parameters: ModuleParameters.unflattened(seeing.map { ($0.0, MLXArray.zeros($0.1.shape, dtype: $0.1.dtype)) }))
            for (path, layer) in layers where Self.isLayer(path) { layer.addOn = nil }
            folded = folded.filter { !Self.isLayer($0) }
        } else {
            model.eyes?.letGo()
            try put(Set(seeing.map { $0.0 }), from: Weights(folder))
        }
        onEngine = toEngine
    }

    /// Puts a reader's add-ons in, each with its share (an averaged reader is several at once); none: the plain model.
    /// `fold`: they are added into the model's own weights, in full precision and rounded once, and a picture then costs no
    /// more than with the plain model. Takes a second or so, for the model is read from its file again.
    /// `large`: for pictures the Neural Engine does not take.
    public func use(_ addOns: [(AddOn, share: Float)], fold: Bool = false, large: Bool = false) throws {
        try change(toEngine: model.eyes != nil && !large)
        var parts: [String: [(a: MLXArray, b: MLXArray, share: Float)]] = [:], seeing = parts
        for (addOn, share) in addOns {
            for (path, w) in addOn.layers {
                if onEngine { seeing[path, default: []].append((w.a, w.b, addOn.scale * share)); continue }
                guard layers[path] != nil else { throw ReaderError.message("no layer \(path)") }
                parts[path, default: []].append((w.a.T, w.b.T, addOn.scale * share))
            }
        }
        if onEngine { return try withError { try model.eyes!.use(seeing) } }
        try unfold(except: fold ? Set(parts.keys) : [])
        if fold { return try self.fold(parts) }
        folded = []
        for (path, layer) in layers {
            layer.addOn = parts[path].map { p in
                (contiguous(concatenated(p.map { $0.a }, axis: 1)), contiguous(concatenated(p.map { $0.b }, axis: 0)),
                 MLXArray(p.flatMap { Array(repeating: $0.share, count: $0.a.dim(1)) }))
            }
        }
        guard mayGoOn() else { throw ReaderError.stopped }
        try withError { eval(layers.values.compactMap { $0.addOn }.flatMap { [$0.a, $0.b, $0.shares] }) }
    }

    /// The model's own weights back in the layers that hold add-ons, but for those about to get others.
    private func unfold(except: Set<String>) throws {
        let back = folded.subtracting(except)
        guard !back.isEmpty else { return }
        try renew(back.sorted()) { _, own in own }
    }

    private func fold(_ parts: [String: [(a: MLXArray, b: MLXArray, share: Float)]]) throws {
        for layer in layers.values { layer.addOn = nil }
        folded.formUnion(parts.keys)
        try renew(parts.keys.sorted()) { path, own in
            var sum = own.asType(.float32)
            for x in parts[path]! { sum = addMM(sum, x.b.T.asType(.float32), x.a.T.asType(.float32) * x.share) }
            return sum.asType(own.dtype)
        }
    }

    /// New weights for these layers, made of the model's own, which are read from the file each time: what was added is
    /// never taken off again. A few layers at a time, and the old ones let go first: all at once would be a second model in memory.
    private func renew(_ paths: [String], _ make: (String, MLXArray) -> MLXArray) throws {
        let own = try Weights(folder)
        for start in stride(from: 0, to: paths.count, by: 4) {
            guard mayGoOn() else { throw ReaderError.stopped }
            let now = Array(paths[start ..< min(start + 4, paths.count)])
            let made = try now.map { make($0, try own($0 + ".weight")) }
            for (path, weight) in zip(now, made) { layers[path]!.update(parameters: ModuleParameters.unflattened([("weight", weight)])) }
            try withError { eval(made) }
        }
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
        try read([gray], width: width, height: height, most: most)[0]
    }

    /// How much of a picture the model is shown. It works as long as what it is shown is large, and half of a picture is
    /// bare paper, and the filler round the box and the row.
    public enum Look: String, Sendable {
        case whole
        /// Without the squares that are one even shade: filler, and paper with nothing at all on it.
        case noFiller
        /// Without the blank paper either (`blank`).
        case noPaper
        /// Without the blank paper first, and then whole where the reader is not `sureEnough`. Long rows of tallies are
        /// miscounted without the paper between them (2 more wrong in 220), but every answer that changed was one the
        /// reader was under 0.98 sure of.
        case unsureAgain
        /// The same, but only really blank paper is left out (`blank`): for the reader of light pencil. With the faint paper out
        /// too, 39 mistakes got past a person on the 13 cleanups instead of 38.
        case lightAgain
        /// `noFiller`, but first without the squares that are all but one even shade (`nearBlank`), and then as `noFiller` where the
        /// reader is not sure. For the copies in which only a plus sign is looked for: of 2,441 such copies of 13 cleanups the
        /// same signs were found, and what the quick look reads of a "10+" it is at most 0.66 sure of.
        case plusAgain
        /// For large pictures on the Neural Engine, which takes half of one: without the blank paper, a little darker than
        /// in `noPaper`. Of 398 such pictures the answers were as good as from the whole one where the ink fits
        /// (`inkFits`, 217 of them), and worse where some of it had to be left out.
        case ink
        /// The same without the faint paper, for those that only fit so. Only where the reader is then `sureEnough`: of 94 such
        /// pictures 43 were, and each of those was read as the graphics chip reads it; of the others 11 were not.
        case faintInk

        /// For the large pictures of which the ink fits (`inkFits`).
        public var ofInk: Bool { self == .ink || self == .faintInk }

        var most: Int? { switch self { case .whole: nil; case .noFiller: 0; case .plusAgain: CardReader.nearBlank; case .noPaper, .lightAgain: CardReader.blank; case .unsureAgain: CardReader.faint; case .ink: 6; case .faintInk: 12 } }
    }

    /// Several pictures of one size. Each is looked at on its own; their answers are written side by side, a word of every
    /// one at a time, which costs little more than one answer.
    /// `guesses`: how each answer may begin, in word pieces. The Neural Engine looks at a guess all at once, and only what
    /// the model itself would have written of it is kept: a wrong guess costs nothing and changes nothing.
    public func read(_ pictures: [[UInt8]], width: Int, height: Int, most: Int = 8, look: Look = .whole, guesses: [[[Int32]]] = []) throws -> [Answer] {
        guard let prompt = fixed.prompts["\(width)x\(height)"] else { throw ReaderError.message("no question for \(width)x\(height)") }
        do {
            var all = try readNow(prompt, pictures, width: width, height: height, most: most, look: look, guesses: guesses)
            // Not where nothing was left out: it would say the same again.
            let unsure = look == .unsureAgain || look == .lightAgain ? all.indices.filter { i in
                guard all[i].sure < Self.surer else { return false }
                let seen = shown(pictures[i], width: width, height: height, look: look).count
                return seen < width * height / 784 && (all[i].sure < Self.sureEnough || seen < Self.squares(pictures[i], width: width, height: height, over: Self.blank).count)
            } : []
            if !unsure.isEmpty {
                for (i, a) in zip(unsure, try readNow(prompt, unsure.map { pictures[$0] }, width: width, height: height, most: most, look: .whole, within: look)) { all[i] = a }
            }
            if look == .plusAgain {
                let shownNow = { (l: Look) in all.indices.map { self.shown(pictures[$0], width: width, height: height, look: l).count } }
                let (quick, full) = (shownNow(look), shownNow(.noFiller)), again = all.indices.filter { all[$0].sure < Self.surelyNoPlus && quick[$0] < full[$0] }
                if !again.isEmpty {
                    for (i, a) in zip(again, try readNow(prompt, again.map { pictures[$0] }, width: width, height: height, most: most, look: .noFiller, guesses: again.map { $0 < guesses.count ? guesses[$0] : [] })) { all[i] = a }
                }
            }
            return all
        } catch { letGo(); throw error }
    }
    public static let sureEnough = 0.98
    /// The same where more than blank paper was left out (`faint`): without that a 2 was read as 3, 0.986 sure.
    static let surer = 0.99
    /// A copy for its plus sign (`plusAgain`) is kept from here on.
    static let surelyNoPlus = 0.8

    /// Waits for what the chip still has in hand and forgets how it ended. iOS refuses work that is waiting when the app
    /// leaves the screen, and MLX keeps that refusal for whoever asks next, which would fail the next picture too.
    private func letGo() {
        try? withError { Stream.defaultStream(.gpu).synchronize() }
    }

    /// Squares with no more than this between their lightest and darkest point are blank. The lightest pencil the app
    /// looks for is 14 darker than the paper.
    static let blank = 4
    /// Hardly more than one shade: paper as the scanner sees it.
    static let nearBlank = 2
    /// The same for a reader that looks again at the whole picture where it is not sure: more of the pictures then fit a smaller size of the Neural Engine's (the graphics chip takes any).
    static let faint = 8

    /// The 28 x 28 squares the model is shown, in reading order: those with more than `most` between their lightest and
    /// darkest point, or all of them. What it is shown stays where it was.
    static func squares(_ gray: [UInt8], width: Int, height: Int, over most: Int?) -> [Int32] {
        let n = 28, across = width / n, all = 0 ..< (height / n) * across
        guard let most else { return all.map(Int32.init) }
        let kept = gray.withUnsafeBufferPointer { g in
            all.filter { k in
                let x = k % across * n, y = k / across * n
                var low = UInt8.max, high = UInt8.min
                for r in y ..< y + n { for v in g[(r * width + x) ..< (r * width + x + n)] { low = min(low, v); high = max(high, v) } }
                return Int(high) - Int(low) > most
            }
        }
        return (kept.isEmpty ? Array(all) : kept).map(Int32.init)
    }

    /// The Neural Engine takes pictures of set sizes: the room left over is filled with the least even of the squares left out.
    private func filled(_ squares: [Int32], _ gray: [UInt8], width: Int, height: Int, look: Look) -> [Int32] {
        guard onEngine else { return squares }
        let all = width * height / 784
        guard let size = Eyes.size(for: squares.count, of: all, look).map({ $0 / 4 }), size < all else { return (0 ..< all).map(Int32.init) }
        let has = Set(squares), n = 28, across = width / n
        let spread = { (k: Int) -> Int in
            var low = UInt8.max, high = UInt8.min
            for r in k / across * n ..< k / across * n + n { for v in gray[(r * width + k % across * n) ..< (r * width + k % across * n + n)] { low = min(low, v); high = max(high, v) } }
            return Int(high) - Int(low)
        }
        let others = (0 ..< all).filter { !has.contains(Int32($0)) }.map { (spread($0), -$0) }.sorted(by: >)
        return (squares + others.prefix(size - squares.count).map { Int32(-$0.1) }).sorted()
    }

    /// The squares of a picture the model is shown.
    private func shown(_ gray: [UInt8], width: Int, height: Int, look: Look) -> [Int32] {
        filled(Self.squares(gray, width: width, height: height, over: look == .unsureAgain && !onEngine ? Self.blank : look.most), gray, width: width, height: height, look: look)
    }

    private func readNow(_ prompt: [Int32], _ pictures: [[UInt8]], width: Int, height: Int, most: Int, look: Look, within: Look? = nil, guesses: [[[Int32]]] = []) throws -> [Answer] {
        try withError { failure in
            // The chip is given the next layer while it works on this one, so it never stands still waiting to be asked. Not
            // all of them at once (`waiting`): every layer in hand holds memory.
            var inHand: [[MLXArray]] = []
            let step: Step = { work in
                guard self.mayGoOn() else { throw ReaderError.stopped }
                asyncEval(work)
                inHand.append(work)
                if inHand.count > self.waiting { eval(inHand.removeFirst()) }
                try failure.check()
            }
            let gh = height / 14, gw = width / 14, shown = pictures.map { self.shown($0, width: width, height: height, look: look) }
            if onEngine, let eyes = model.eyes {
                // The second look of `unsureAgain` keeps the files of the first: the next pictures need them, and loading them each time took the phone longer than they saved.
                eyes.only(for: width * height / 784, within ?? look)
                let answers = try engineReads(eyes, prompt, pictures, shown: shown, width: width, height: height, most: most, guesses: guesses)
                try failure.check()
                return answers
            }
            let begun = try pictures.indices.map { i in
                let seen = try model.vision(input(pictures[i], width: width, height: height), squares: shown[i], gh: gh, gw: gw, step: step)
                try step([seen])
                let b = try model.start(prompt: prompt, squares: shown[i], gh: gh, gw: gw, step: step, seen: seen)
                try step([b.scores] + b.memo.keys.compactMap { $0 } + b.memo.values.compactMap { $0 })
                return b
            }
            return try answers(begun, most: most, step: step)
        }
    }

    /// The numbers the model has for 0 to 9, and a word's own numbers as the layers take them.
    private lazy var digits = (0 ... 9).map { d in fixed.pieces.firstIndex(of: String(format: "%02x", 48 + d))! }
    private var known: [Int32: [Float16]] = [:]
    private func own(_ word: Int32) -> [Float16] {
        if let w = known[word] { return w }
        let w = model.text.model.embed(MLXArray([word])).asType(.float16).asArray(Float16.self)
        known[word] = w
        return w
    }

    /// A picture on its way through the Neural Engine.
    private struct Going {
        let i: Int, squares: Range<Int>, next: Int32
        var words: [Eyes.Word], tokens: [Int] = [], sure = 0.0
        /// What is asked now: the words that may come next and where they are in `ask`.
        var ask: Eyes.Ask, place: [[Int]: Int], job: Chip.Job<(seen: MLMultiArray, out: MLMultiArray)>
    }

    /// The pictures on the Neural Engine, two under way at once: one is looked at while the other is made ready or its answer written.
    private func engineReads(_ eyes: Eyes, _ prompt: [Int32], _ pictures: [[UInt8]], shown: [[Int32]], width: Int, height: Int, most: Int, guesses: [[[Int32]]]) throws -> [Answer] {
        defer { chip.finish() }   // also when it is stopped: nothing may change under the chip's hands
        let gh = height / 14, gw = width / 14, first = prompt.firstIndex(of: Int32(Sizes().picture))!, count = gh / 2 * (gw / 2)
        let turns = model.vision.turns(gh: gh, gw: gw)
        // What may come next, as far as there is room: each digit, then what was guessed, and then each two digits. In the small
        // size if the first two fit there: two looks at it, for an answer nobody guessed, take a third longer than one at the large.
        func question(_ i: Int, _ words: [Eyes.Word], _ squares: Range<Int>, next: Int32, written: [Int]) throws -> (Eyes.Ask, [[Int]: Int]) {
            var after: [(word: Eyes.Word, behind: Int)] = [], place: [[Int]: Int] = [[]: -1]
            let guessed = (i < guesses.count ? guesses[i].map { $0.map(Int.init) } : []).filter { $0.starts(with: written) }.map { Array($0[written.count...]) }
            let wanted = Set((digits.map { [$0] } + guessed).flatMap { g in g.indices.map { Array(g[...$0]) } }).count
            let small = Eyes.room(after: words.count, small: true) >= wanted
            func room() -> Int { Eyes.room(after: words.count + after.count, small: small) }
            func put(_ answer: [Int]) {
                for n in answer.indices where place[Array(answer[...n])] == nil && room() > 0 {
                    let p = next + Int32(written.count + n)
                    place[Array(answer[...n])] = after.count
                    after.append((Eyes.Word(what: own(Int32(answer[n])), place: (p, p, p)), place[Array(answer[..<n])]!))
                }
            }
            if room() >= 10 { for d in digits { put([d]) } }
            guessed.forEach(put)
            if !small, room() >= 100 { for a in digits { for b in digits { put([a, b]) } } }
            return (try eyes.ask(words, squares: squares, after: after), place)
        }
        func begin(_ i: Int) throws -> Going {
            guard mayGoOn() else { throw ReaderError.stopped }
            let squares = shown[i], (places, next) = CardModel.places(before: first, after: prompt.count - first - count, squares: squares, gh: gh, gw: gw)
            let asked = Array(prompt[..<first]) + squares.map { _ in prompt[first] } + Array(prompt[(first + count)...])
            let words = zip(asked, places).map { Eyes.Word(what: own($0), place: $1) }, range = first ..< first + squares.count
            let picture = try eyes.picture(input(pictures[i], width: width, height: height), squares: squares, turns: turns), (ask, place) = try question(i, words, range, next: next, written: [])
            return Going(i: i, squares: range, next: next, words: words, ask: ask, place: place, job: chip.start { let seen = try eyes.look(picture); return (seen, try eyes.read(seen, ask)) })
        }
        var answers = [Answer?](repeating: nil, count: pictures.count), going: [Going] = [], begun = 0
        while begun < pictures.count || !going.isEmpty {
            while going.count < 2, begun < pictures.count { going.append(try begin(begun)); begun += 1 }
            var g = going.removeFirst()
            let (seen, out) = try g.job.wait()
            var come: [Int] = []
            while answers[g.i] == nil, let at = g.place[come] {
                guard mayGoOn() else { throw ReaderError.stopped }
                let scores = logSoftmax(model.text.scores(MLXArray(Eyes.seen(out, g.ask, at: at), [1, 1, Sizes().hidden]).asType(model.text.model.embed.weight.dtype)).asType(.float32), axis: -1), best = argMax(scores, axis: -1)
                let value = takeAlong(scores, best.expandedDimensions(axis: 1), axis: 1)
                eval(best, value)
                let token = Int(best.asArray(Int32.self)[0])
                g.sure += Double(value.asArray(Float.self)[0])
                g.tokens.append(token); come.append(token)
                if fixed.ends.contains(token) || g.tokens.count >= most { answers[g.i] = Answer(text: words(g.tokens), tokens: g.tokens, sure: exp(g.sure)) }
            }
            eyes.done(g.ask)
            guard answers[g.i] == nil else { continue }
            g.words += come.enumerated().map { let p = g.next + Int32(g.tokens.count - come.count + $0); return Eyes.Word(what: own(Int32($1)), place: (p, p, p)) }
            guard mayGoOn() else { throw ReaderError.stopped }
            let (ask, place) = try question(g.i, g.words, g.squares, next: g.next, written: g.tokens)
            (g.ask, g.place, g.job) = (ask, place, chip.start { (seen, try eyes.read(seen, ask)) })
            going.append(g)
        }
        return answers.map { $0! }
    }

    /// Writes the answers out, a word of each at a time, until all are done.
    private func answers(_ begun: [Begun], most: Int, step: Step) throws -> [Answer] {
        var tokens = begun.map { _ in [Int]() }, sure = begun.map { _ in 0.0 }, writing = Array(begun.indices)
        var out = stacked(begun.map { $0.scores }), together: Together?
        while true {
            let scores = logSoftmax(out.asType(.float32), axis: -1), best = argMax(scores, axis: -1)
            let value = takeAlong(scores, best.expandedDimensions(axis: 1), axis: 1).squeezed(axis: 1)
            try step([best, value])
            let next = best.asArray(Int32.self), how = value.asArray(Float.self)
            var goesOn: [Int] = []   // places in `writing`
            for (at, i) in writing.enumerated() {
                tokens[i].append(Int(next[at]))
                sure[i] += Double(how[at])
                if !fixed.ends.contains(Int(next[at])) && tokens[i].count < most { goesOn.append(at) }
            }
            if goesOn.isEmpty { break }
            if together == nil { together = Together(goesOn.map { begun[$0] }) } else if goesOn.count < writing.count { together!.keep(goesOn) }
            writing = goesOn.map { writing[$0] }
            out = try model.next(goesOn.map { next[$0] }, together!, step: step)
        }
        return zip(tokens, sure).map { Answer(text: words($0), tokens: $0, sure: exp($1)) }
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
