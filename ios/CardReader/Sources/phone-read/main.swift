// phone-read MODEL_FOLDER PICS/SET-KIND OUT.json [--lora FOLDER[:SHARE]]... [--half] [--look whole|noFiller|noPaper|unsureAgain|ink] [--most N] [--only N] [--keys FILE] [--check]
// Reads every picture of a set with one reader, in the phone's own engine, and says how long it took and the most memory it used.
// phone-read --serve FOLDER READERS_FOLDER: reads for the app in the simulator, where MLX does not run (HandReaders.standIn).
import CardReader
import Foundation
import MLX

setvbuf(stdout, nil, _IOLBF, 0)
var args = Array(CommandLine.arguments.dropFirst()), loras: [(String, Float)] = [], most = 8, only = Int.max, keys: Set<String>?, half = false, check = false, look = CardReader.Look.whole, plain: [String] = []
while !args.isEmpty {
    let a = args.removeFirst()
    switch a {
    case "--lora": let p = args.removeFirst().split(separator: ":"); loras.append((String(p[0]), p.count > 1 ? Float(p[1])! : 1))
    case "--most": most = Int(args.removeFirst())!
    case "--only": only = Int(args.removeFirst())!
    case "--keys": keys = Set(try JSONDecoder().decode([String].self, from: Data(contentsOf: URL(fileURLWithPath: args.removeFirst()))))   // only these boxes
    case "--half": half = true
    case "--look": look = CardReader.Look(rawValue: args.removeFirst())!
    case "--check": check = true
    default: plain.append(a)
    }
}
let waiting = Int(ProcessInfo.processInfo.environment["WAITING"] ?? "") ?? 1   // as on a phone with memory to spare; 0: as on one without
let eyes = ProcessInfo.processInfo.environment["EYES"].map { URL(fileURLWithPath: $0) }   // the picture half on the Neural Engine
let fold = ProcessInfo.processInfo.environment["FOLD"] == "1"   // the add-ons put into the model's own weights
if plain.first == "--serve" {
    struct Ask: Decodable { let width: Int, height: Int, most: Int, addOns: [String: Float], fold: Bool?, look: String?, large: Bool?, guesses: [[[Int32]]]? }
    let folder = URL(fileURLWithPath: plain[1]), readers = URL(fileURLWithPath: plain[2]), files = FileManager.default
    let reader = try CardReader(model: readers, fixed: readers.appendingPathComponent("fixed.json"), eyes: eyes)
    reader.waiting = waiting
    var using: ([String: Float], Bool, Bool)?, read = 0
    print("ready")
    while true {
        let asks = ((try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "json" }
        if asks.isEmpty { usleep(10_000); continue }
        for file in asks {
            let ask = try JSONDecoder().decode(Ask.self, from: Data(contentsOf: file)), name = file.deletingPathExtension(), picture = name.appendingPathExtension("gray")
            let put = ask.fold ?? fold, large = ask.large ?? CardReader.isLarge(width: ask.width, height: ask.height)
            if using == nil || using! != (ask.addOns, put, large) {
                try reader.use(ask.addOns.sorted { $0.key < $1.key }.map { (try AddOn(folder: readers.appendingPathComponent($0.key), half: true), share: $0.value) }, fold: put, large: large)
                using = (ask.addOns, put, large)
                print("\(read) read, now", ask.addOns.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: " + "))
            }
            let gray = [UInt8](try Data(contentsOf: picture)), size = ask.width * ask.height
            let answers: [[String: Any]] = try reader.read(stride(from: 0, to: gray.count, by: size).map { Array(gray[$0 ..< $0 + size]) }, width: ask.width, height: ask.height, most: ask.most, look: ask.look.flatMap(CardReader.Look.init) ?? .whole, guesses: ask.guesses ?? [])
                .map { ["text": $0.text, "conf": $0.sure] }
            read += answers.count
            try JSONSerialization.data(withJSONObject: answers).write(to: name.appendingPathExtension("reply"), options: .atomic)
            try files.removeItem(at: file); try files.removeItem(at: picture)
        }
    }
}
struct Set_: Decodable { let width: Int, height: Int, keys: [String] }
let model = URL(fileURLWithPath: plain[0]), pics = plain[1], folder = URL(fileURLWithPath: pics).deletingLastPathComponent()
Memory.cacheLimit = (Int(ProcessInfo.processInfo.environment["CACHE"] ?? "") ?? 256) << 20
func most(_ what: String) { print(String(format: "  %@: now %.2f GB, at most %.2f, kept spare %.2f", what, Double(Memory.activeMemory) / 1e9, Double(Memory.peakMemory) / 1e9, Double(Memory.cacheMemory) / 1e9)); Memory.peakMemory = 0 }
var t = Date()
let reader = try CardReader(model: model, fixed: folder.appendingPathComponent("fixed.json"), eyes: eyes)
reader.waiting = waiting
print(String(format: "loaded in %.1f s, %.2f GB", -t.timeIntervalSinceNow, Double(Memory.activeMemory) / 1e9))
most("model in")
if check {
    for (w, h) in [(448, 280), (728, 280), (1120, 392)] {
        let gray = [UInt8](try Data(contentsOf: folder.appendingPathComponent("check-\(w)x\(h).gray")))
        let want = try Data(contentsOf: folder.appendingPathComponent("check-\(w)x\(h).f32")).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        let got = reader.input(gray, width: w, height: h).asArray(Float.self)
        print("input \(w)x\(h):", got.count == want.count, "largest difference", zip(got, want).map { abs($0 - $1) }.max()!)
    }
}
t = Date()
let set = try JSONDecoder().decode(Set_.self, from: Data(contentsOf: URL(fileURLWithPath: pics + ".json")))
try reader.use(loras.map { (try AddOn(folder: URL(fileURLWithPath: $0.0), half: half), share: $0.1) }, fold: fold, large: !look.ofInk && CardReader.isLarge(width: set.width, height: set.height))
print(String(format: "reader put in in %.2f s", -t.timeIntervalSinceNow))
most("reader in")
let bytes = try Data(contentsOf: URL(fileURLWithPath: pics + ".gray"), options: .mappedIfSafe), size = set.width * set.height
var out: [[String: Any]] = []; t = Date(); let began = t; let n = min(only, set.keys.count)
if check {
    // Stopped in the middle of a picture, wherever that is, it says so, and reading the picture again gives the same.
    let picture = [UInt8](bytes[0 ..< size]), whole = try reader.read(picture, width: set.width, height: set.height, most: most)
    for at in [0, 1, 30, 41, 42] {
        var asked = 0, stopped = false
        reader.mayGoOn = { asked += 1; return asked <= at }
        do { _ = try reader.read(picture, width: set.width, height: set.height, most: most) } catch ReaderError.stopped { stopped = true }
        reader.mayGoOn = { true }
        let again = try reader.read(picture, width: set.width, height: set.height, most: most)
        print("stopped at step \(at):", stopped, "| the same again:", again.text == whole.text && again.sure == whole.sure)
    }
}
// What the first reader said, for the guesses, as the app has it (SAID: a file this program wrote).
struct Said: Decodable { let key: String, text: String }
let said = try ProcessInfo.processInfo.environment["SAID"].map { Dictionary(try JSONDecoder().decode([Said].self, from: Data(contentsOf: URL(fileURLWithPath: $0))).map { ($0.key, $0.text) }) { $1 } } ?? [:]
let together = Int(ProcessInfo.processInfo.environment["TOGETHER"] ?? "") ?? 8
var which = (0 ..< n).filter { keys?.contains(set.keys[$0]) ?? true }
var took: [Double] = []   // seconds a picture, a batch at a time
func picture(_ i: Int) -> [UInt8] { [UInt8](bytes[i * size ..< (i + 1) * size]) }
// As in the app: large pictures whose ink does not fit on the Neural Engine are for the graphics chip, after the others.
let large = look.ofInk ? which.filter { !CardReader.inkFits(picture($0), width: set.width, height: set.height, look: look) } : [], small = Set(which).subtracting(large)
which = which.filter(small.contains)
let here = which.count
which += large
let starts = Array(stride(from: 0, to: here, by: together)) + Array(stride(from: here, to: which.count, by: together))
for start in starts {
    let t = Date()
    let part = Array(which[start ..< min(start + together, start < here ? here : which.count)])
    if look.ofInk, start == here { try reader.use(loras.map { (try AddOn(folder: URL(fileURLWithPath: $0.0), half: half), share: $0.1) }, fold: fold, large: true); print("\(large.count) of \(which.count) for the graphics chip") }
    let answers = try reader.read(part.map(picture), width: set.width, height: set.height, most: most, look: start < here ? look : .noFiller,
                                  guesses: part.map { Labels.guesses(picture: String(pics.split(separator: "-").last!), row: Int(set.keys[$0].split(separator: ":").last!)!, number: said[set.keys[$0]] ?? "") })
    for (i, a) in zip(part, answers) { out.append(["key": set.keys[i], "text": a.text, "conf": a.sure, "tokens": a.tokens]) }
    took.append(-t.timeIntervalSinceNow / Double(part.count))
    if start / together % max(1, which.count / together / 20) == 0 { print(String(format: "%d of %d, %.0f s", out.count, which.count, -began.timeIntervalSinceNow)) }
}
try JSONSerialization.data(withJSONObject: out).write(to: URL(fileURLWithPath: plain[2]))
most("reading")
// The first batch is not in the middle one: the model's files are loaded in it, and sometimes made ready anew.
print(String(format: "done: %.3f s a picture, %.3f in the middle batch", -t.timeIntervalSinceNow / Double(max(1, out.count)), took.sorted()[took.count / 2]))
print("files loaded: \(reader.loads.files), \(String(format: "%.1f", reader.loads.seconds)) s")
