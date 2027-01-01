// GLM-OCR for one small gray picture and one fixed question. The maths follows GlmOcr.swift of mlx-swift-lm
// (MIT, Copyright (c) 2024 ml-explore; a port of mlx-vlm's glm_ocr), cut down to what the cards need:
// one picture at a time, and only the last position goes through the output layer.
import Foundation
import MLX
import MLXFast
import MLXNN

struct Sizes {
    // The model's own numbers (config.json).
    let hidden = 1536, layers = 16, heads = 16, kvHeads = 8, headDim = 128, words = 59392, inner = 4608
    let split = [16, 40], theta: Float = 10_000, eps: Float = 1e-5
    let vHidden = 1024, vLayers = 24, vHeads = 16, vInner = 4096, patch = 14, merge = 2
    let picture = 59280
}
private let s = Sizes()

// MARK: The picture

private func halfTurn(_ x: MLXArray) -> MLXArray {
    let h = x.dim(-1) / 2
    return concatenated([-x[.ellipsis, h...], x[.ellipsis, ..<h]], axis: -1)
}

final class VisionAttention: Module {
    @ModuleInfo var qkv: Linear
    @ModuleInfo var proj: Linear
    @ModuleInfo(key: "q_norm") var qNorm: RMSNorm
    @ModuleInfo(key: "k_norm") var kNorm: RMSNorm

    override init() {
        let head = s.vHidden / s.vHeads
        _qkv.wrappedValue = Linear(s.vHidden, s.vHidden * 3)
        _proj.wrappedValue = Linear(s.vHidden, s.vHidden)
        _qNorm.wrappedValue = RMSNorm(dimensions: head, eps: s.eps)
        _kNorm.wrappedValue = RMSNorm(dimensions: head, eps: s.eps)
    }

    func callAsFunction(_ x: MLXArray, cos: MLXArray, sin: MLXArray) -> MLXArray {
        let n = x.dim(0), all = qkv(x).reshaped(n, 3, s.vHeads, -1).transposed(1, 0, 2, 3)
        var q = qNorm(all[0]), k = kNorm(all[1])
        q = ((q * cos) + (halfTurn(q) * sin)).asType(q.dtype)
        k = ((k * cos) + (halfTurn(k) * sin)).asType(k.dtype)
        let lay = { (m: MLXArray) in m.transposed(1, 0, 2).expandedDimensions(axis: 0) }
        let out = MLXFast.scaledDotProductAttention(
            queries: lay(q), keys: lay(k), values: lay(all[2]), scale: pow(Float(s.vHidden / s.vHeads), -0.5), mask: .none)
        return proj(out.transposed(0, 2, 1, 3).reshaped(n, -1))
    }
}

final class GatedMLP: Module {
    @ModuleInfo(key: "gate_proj") var gate: Linear
    @ModuleInfo(key: "up_proj") var up: Linear
    @ModuleInfo(key: "down_proj") var down: Linear
    init(_ size: Int, _ inner: Int) {
        _gate.wrappedValue = Linear(size, inner); _up.wrappedValue = Linear(size, inner); _down.wrappedValue = Linear(inner, size)
    }
    func callAsFunction(_ x: MLXArray) -> MLXArray { down(silu(gate(x)) * up(x)) }
}

final class VisionBlock: Module {
    let norm1 = RMSNorm(dimensions: s.vHidden, eps: s.eps), norm2 = RMSNorm(dimensions: s.vHidden, eps: s.eps)
    let attn = VisionAttention(), mlp = GatedMLP(s.vHidden, s.vInner)
    func callAsFunction(_ x: MLXArray, cos: MLXArray, sin: MLXArray) -> MLXArray {
        let h = x + attn(norm1(x), cos: cos, sin: sin)
        return h + mlp(norm2(h))
    }
}

final class PatchEmbed: Module {
    let proj = Conv3d(inputChannels: 3, outputChannels: s.vHidden, kernelSize: [2, 14, 14], stride: [2, 14, 14])
}

final class Merger: Module {
    @ModuleInfo var proj: Linear
    @ModuleInfo(key: "post_projection_norm") var norm: LayerNorm
    @ModuleInfo(key: "gate_proj") var gate: Linear
    @ModuleInfo(key: "up_proj") var up: Linear
    @ModuleInfo(key: "down_proj") var down: Linear
    override init() {
        _proj.wrappedValue = Linear(s.hidden, s.hidden, bias: false)
        _norm.wrappedValue = LayerNorm(dimensions: s.hidden)
        _gate.wrappedValue = Linear(s.hidden, s.inner, bias: false)
        _up.wrappedValue = Linear(s.hidden, s.inner, bias: false)
        _down.wrappedValue = Linear(s.inner, s.hidden, bias: false)
    }
    func callAsFunction(_ x: MLXArray) -> MLXArray {
        let h = gelu(norm(proj(x)))
        return down(silu(gate(h)) * up(h))
    }
}

final class VisionTower: Module {
    @ModuleInfo(key: "patch_embed") var patchEmbed: PatchEmbed
    let blocks: [VisionBlock]
    @ModuleInfo(key: "post_layernorm") var postNorm: RMSNorm
    let downsample: Conv2d
    let merger = Merger()

    override init() {
        _patchEmbed.wrappedValue = PatchEmbed()
        blocks = (0 ..< s.vLayers).map { _ in VisionBlock() }
        _postNorm.wrappedValue = RMSNorm(dimensions: s.vHidden, eps: s.eps)
        downsample = Conv2d(inputChannels: s.vHidden, outputChannels: s.hidden, kernelSize: 2, stride: 2)
    }

    /// Where each piece is, as the turns the layers give it. The same for every picture of a size, so made once.
    private var made: [String: (MLXArray, MLXArray)] = [:]
    func turns(gh: Int, gw: Int) -> (MLXArray, MLXArray) {
        if let m = made["\(gh)x\(gw)"] { return m }
        var rows: [Int32] = [], columns: [Int32] = []
        for a in stride(from: 0, to: gh, by: 2) { for b in stride(from: 0, to: gw, by: 2) {
            for (i, j) in [(0, 0), (0, 1), (1, 0), (1, 1)] { rows.append(Int32(a + i)); columns.append(Int32(b + j)) }
        } }
        let quarter = s.vHidden / s.vHeads / 2
        let speeds = 1.0 / pow(s.theta, MLXArray(stride(from: 0, to: quarter, by: 2)).asType(.float32) / Float(quarter))
        let turn = concatenated([rows, columns].map { outer(MLXArray($0).asType(.float32), speeds) }, axis: -1)
        let wide = { (m: MLXArray) in tiled(m.expandedDimensions(axis: 1), repetitions: [1, 1, 2]) }
        let c = wide(MLX.cos(turn)), sn = wide(MLX.sin(turn))
        eval(c, sn)
        made["\(gh)x\(gw)"] = (c, sn)
        return (c, sn)
    }

    /// `x`: 14 x 14 pieces in two-by-two order, gh x gw of them.
    func callAsFunction(_ x: MLXArray, squares: [Int32], gh: Int, gw: Int, step: Step) throws -> MLXArray {
        let weight = patchEmbed.proj.weight
        let all = squares.count * 4 == x.dim(0), kept = MLXArray(squares.flatMap { k in (0 ..< 4).map { k * 4 + $0 } })
        let x = all ? x : x[kept]
        var h = patchEmbed.proj(x.asType(weight.dtype).reshaped(-1, 3, 2, 14, 14).movedAxis(source: 1, destination: 4)).reshaped(-1, s.vHidden)
        var (c, sn) = turns(gh: gh, gw: gw)
        if !all { c = c[kept]; sn = sn[kept] }
        // A layer at a time (`CardReader.waiting`): queued all at once they need 0.7 GB more, which a phone does not have to spare.
        for block in blocks { h = block(h, cos: c, sin: sn); try step([h]) }
        return merger(downsample(postNorm(h).reshaped(-1, 2, 2, s.vHidden)).reshaped(-1, s.hidden))
    }
}

// MARK: The words

/// Has the work so far done; throws if it failed or has to stop (`CardReader.mayGoOn`).
typealias Step = ([MLXArray]) throws -> Void

/// What the text half remembers of one box, one entry a layer.
final class Memo { var keys: [MLXArray?], values: [MLXArray?]; init() { keys = .init(repeating: nil, count: s.layers); values = keys } }

/// A picture looked at: the scores of its answer's first word, where the next word goes, and what is remembered of it.
struct Begun { let scores: MLXArray, place: Int32, memo: Memo }

/// Several answers being written side by side. What is remembered of each has its own length, so the shorter ones get
/// empty room in front, which `mask` keeps from being looked at.
final class Together {
    let memo = Memo()
    var places: [Int32], mask: MLXArray
    init(_ all: [Begun]) {
        let lengths = all.map { $0.memo.keys[0]!.dim(2) }, longest = lengths.max()!
        let side = { (m: [MLXArray]) in
            concatenated(zip(m, lengths).map { x, n in n == longest ? x : padded(x, widths: [0, 0, [longest - n, 0], 0]) }, axis: 0)
        }
        for layer in memo.keys.indices {
            memo.keys[layer] = side(all.map { $0.memo.keys[layer]! })
            memo.values[layer] = side(all.map { $0.memo.values[layer]! })
        }
        places = all.map { $0.place }
        mask = MLXArray(lengths.flatMap { n in (0 ..< longest).map { $0 >= longest - n } }, [all.count, 1, 1, longest])
    }
    /// Only these go on.
    func keep(_ which: [Int]) {
        let w = MLXArray(which.map(Int32.init))
        for layer in memo.keys.indices { memo.keys[layer] = memo.keys[layer]![w]; memo.values[layer] = memo.values[layer]![w] }
        places = which.map { places[$0] }
        mask = mask[w]
    }
}

private func quarterTurn(_ x: MLXArray) -> MLXArray {
    let n = x.dim(-1)
    return stacked([-x[.ellipsis, stride(from: 1, to: n, by: 2)], x[.ellipsis, stride(from: 0, to: n, by: 2)]], axis: -1).reshaped(x.shape)
}

final class TextAttention: Module {
    @ModuleInfo(key: "q_proj") var q: Linear
    @ModuleInfo(key: "k_proj") var k: Linear
    @ModuleInfo(key: "v_proj") var v: Linear
    @ModuleInfo(key: "o_proj") var o: Linear
    override init() {
        _q.wrappedValue = Linear(s.hidden, s.heads * s.headDim, bias: false)
        _k.wrappedValue = Linear(s.hidden, s.kvHeads * s.headDim, bias: false)
        _v.wrappedValue = Linear(s.hidden, s.kvHeads * s.headDim, bias: false)
        _o.wrappedValue = Linear(s.heads * s.headDim, s.hidden, bias: false)
    }
    func callAsFunction(_ x: MLXArray, cos: MLXArray, sin: MLXArray, mask: MLXArray?, memo: Memo, layer: Int) -> MLXArray {
        let many = x.dim(0), n = x.dim(1), lay = { (m: MLXArray, heads: Int) in m.reshaped(many, n, heads, s.headDim).transposed(0, 2, 1, 3) }
        var a = lay(q(x), s.heads), b = lay(k(x), s.kvHeads), c = lay(v(x), s.kvHeads)
        a = (a * cos) + (quarterTurn(a) * sin); b = (b * cos) + (quarterTurn(b) * sin)
        if let k0 = memo.keys[layer], let v0 = memo.values[layer] { b = concatenated([k0, b], axis: 2); c = concatenated([v0, c], axis: 2) }
        memo.keys[layer] = b; memo.values[layer] = c
        let out = MLXFast.scaledDotProductAttention(
            queries: a, keys: b, values: c, scale: pow(Float(s.headDim), -0.5), mask: mask.map { .array($0) } ?? (n > 1 ? .causal : .none))
        return o(out.transposed(0, 2, 1, 3).reshaped(many, n, -1))
    }
}

final class TextMLP: Module {
    @ModuleInfo(key: "gate_up_proj") var gateUp: Linear
    @ModuleInfo(key: "down_proj") var down: Linear
    override init() {
        _gateUp.wrappedValue = Linear(s.hidden, s.inner * 2, bias: false); _down.wrappedValue = Linear(s.inner, s.hidden, bias: false)
    }
    func callAsFunction(_ x: MLXArray) -> MLXArray { let p = split(gateUp(x), parts: 2, axis: -1); return down(silu(p[0]) * p[1]) }
}

final class TextLayer: Module {
    @ModuleInfo(key: "self_attn") var attention: TextAttention
    let mlp = TextMLP()
    @ModuleInfo(key: "input_layernorm") var n1: RMSNorm
    @ModuleInfo(key: "post_self_attn_layernorm") var n2: RMSNorm
    @ModuleInfo(key: "post_attention_layernorm") var n3: RMSNorm
    @ModuleInfo(key: "post_mlp_layernorm") var n4: RMSNorm
    override init() {
        _attention.wrappedValue = TextAttention(); let norm = { RMSNorm(dimensions: s.hidden, eps: s.eps) }
        _n1.wrappedValue = norm(); _n2.wrappedValue = norm(); _n3.wrappedValue = norm(); _n4.wrappedValue = norm()
    }
    func callAsFunction(_ x: MLXArray, cos: MLXArray, sin: MLXArray, mask: MLXArray?, memo: Memo, layer: Int) -> MLXArray {
        let h = x + n2(attention(n1(x), cos: cos, sin: sin, mask: mask, memo: memo, layer: layer))
        return h + n4(mlp(n3(h)))
    }
}

final class TextModel: Module {
    @ModuleInfo(key: "embed_tokens") var embed: Embedding
    let layers: [TextLayer]
    let norm = RMSNorm(dimensions: s.hidden, eps: s.eps)
    override init() {
        _embed.wrappedValue = Embedding(embeddingCount: s.words, dimensions: s.hidden)
        layers = (0 ..< s.layers).map { _ in TextLayer() }
    }
}

final class TextHalf: Module {
    let model = TextModel()
    @ModuleInfo(key: "lm_head") var head: Linear
    override init() { _head.wrappedValue = Linear(s.hidden, s.words, bias: false) }

    /// The scores of each answer's next word. `places`: each word's place in time, down and across (3 x answers x words).
    func callAsFunction(_ x: MLXArray, places: MLXArray, mask: MLXArray? = nil, memo: Memo, step: Step) throws -> MLXArray {
        let turn = Self.turns(places)
        let twice = { (m: MLXArray) in repeated(m, count: 2, axis: -1).asType(x.dtype).expandedDimensions(axis: 1) }
        let c = twice(MLX.cos(turn)), sn = twice(MLX.sin(turn))
        var h = x
        for (i, layer) in model.layers.enumerated() { h = layer(h, cos: c, sin: sn, mask: mask, memo: memo, layer: i); if x.dim(1) > 1 { try step([h]) } }
        return scores(h[0..., (h.dim(1) - 1)..., 0...])
    }

    func scores(_ last: MLXArray) -> MLXArray { head(model.norm(last))[0..., 0] }

    /// How far each word is turned for its place: answers x words x 64.
    static func turns(_ places: MLXArray) -> MLXArray {
        let speeds = 1.0 / pow(s.theta, MLXArray(stride(from: 0, to: s.headDim, by: 2)).asType(.int64).asType(.float32) / Float(s.headDim))
        let turns = places.asType(.float32).expandedDimensions(axis: 3) * speeds   // 3, answers, words, 64
        let parts = split(turns, indices: s.split, axis: -1)
        return concatenated(parts.enumerated().map { i, p in p[i % 3] }, axis: -1)
    }
}

final class CardModel: Module {
    @ModuleInfo(key: "vision_tower") var vision: VisionTower
    @ModuleInfo(key: "language_model") var text: TextHalf
    var eyes: Eyes?
    override init() { _vision.wrappedValue = VisionTower(); _text.wrappedValue = TextHalf() }

    /// The published weights under this code's names; the layer the model does not use at reading time is left out.
    static func named(_ weights: [String: MLXArray]) -> [String: MLXArray] {
        var out: [String: MLXArray] = [:]
        for (key, value) in weights where !key.contains("language_model.layers.\(s.layers).") {
            let k = named(key)
            var v = value
            if k == "vision_tower.patch_embed.proj.weight", v.dim(1) == 3 { v = v.transposed(0, 2, 3, 4, 1) }
            if k == "vision_tower.downsample.weight", v.dim(1) == s.vHidden { v = v.transposed(0, 2, 3, 1) }
            out[k] = v
        }
        return out
    }

    static func named(_ k: String) -> String {
        if k.hasPrefix("model.visual.") { return "vision_tower." + k.dropFirst("model.visual.".count) }
        if k.hasPrefix("model.language_model.") { return "language_model.model." + k.dropFirst("model.language_model.".count) }
        return k == "lm_head.weight" ? "language_model.lm_head.weight" : k
    }

    /// The scores of the first word of the answer, and the place the next one goes.
    func start(prompt: [Int32], squares: [Int32], gh: Int, gw: Int, step: Step, seen: MLXArray) throws -> Begun {
        let memo = Memo()
        let first = prompt.firstIndex(of: Int32(s.picture))!, count = gh / 2 * (gw / 2)
        let words = text.model.embed(MLXArray(prompt, [1, prompt.count]))
        let x = concatenated([words[0..., ..<first, 0...], seen.asType(words.dtype).expandedDimensions(axis: 0), words[0..., (first + count)..., 0...]], axis: 1)
        let (places, next) = Self.places(before: first, after: prompt.count - first - count, squares: squares, gh: gh, gw: gw)
        return Begun(scores: try text(x, places: MLXArray(places.map { $0.0 } + places.map { $0.1 } + places.map { $0.2 }, [3, 1, places.count]), memo: memo, step: step)[0], place: next, memo: memo)
    }

    /// Where each word of the question and the picture is in time, down and across, and where the answer begins.
    static func places(before first: Int, after: Int, squares: [Int32], gh: Int, gw: Int) -> ([(Int32, Int32, Int32)], next: Int32) {
        var all: [(Int32, Int32, Int32)] = [], next = Int32(0)
        let word = { (n: Int) in for _ in 0 ..< n { all.append((next, next, next)); next += 1 } }
        word(first)
        for k in squares { all.append((next, next + k / Int32(gw / 2), next + k % Int32(gw / 2))) }   // each where it was
        next += Int32(max(gh, gw) / 2)
        word(after)
        return (all, next)
    }

    /// One more word for each answer.
    func next(_ tokens: [Int32], _ all: Together, step: Step) throws -> MLXArray {
        let n = tokens.count
        all.mask = concatenated([all.mask, MLXArray.ones([n, 1, 1, 1], type: Bool.self)], axis: 3)
        defer { all.places = all.places.map { $0 + 1 } }
        return try text(text.model.embed(MLXArray(tokens, [n, 1])), places: MLXArray(all.places + all.places + all.places, [3, n, 1]), mask: all.mask, memo: all.memo, step: step)
    }
}
