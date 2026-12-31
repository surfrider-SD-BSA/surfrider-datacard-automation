// swift-tools-version: 5.6
// ONNX Runtime 1.20.0 for the older readers (Tally/OtherReaders.swift). Microsoft took the Swift package
// (onnxruntime-swift-package-manager 1.20.0, MIT) and its download off the internet in December 2026, so what the
// app uses of it is kept here: `objectivec` as it was, and the compiled library, which is 44 MB and not in git:
//   ios/OnnxRuntime/onnxruntime-1.20.0.zip
//   SHA-256 50891a8aadd17d4811acb05ed151ba6c394129bb3ab14e843b0fc83a48d450ff (pod-archive-onnxruntime-c-1.20.0.zip)
import PackageDescription

let package = Package(
    name: "OnnxRuntime",
    platforms: [.iOS(.v13), .macOS(.v11)],
    products: [.library(name: "onnxruntime", type: .static, targets: ["OnnxRuntimeBindings"])],
    targets: [
        .target(name: "OnnxRuntimeBindings", dependencies: ["onnxruntime"], path: "objectivec", cxxSettings: [.define("SPM_BUILD")]),
        .binaryTarget(name: "onnxruntime", path: "onnxruntime-1.20.0.zip"),
    ],
    cxxLanguageStandard: .cxx17
)
