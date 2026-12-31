// swift-tools-version: 6.2
// The handwriting reader (GLM-OCR with the add-ons trained on the chapter's cards) in Apple's MLX, for the iPhone app.
// It needs a real iPhone or a Mac: MLX does not run in the simulator. Build it with xcodebuild, not `swift build`, which leaves out the graphics code.
import PackageDescription

let package = Package(
    name: "CardReader",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "CardReader", targets: ["CardReader"]),
        .executable(name: "phone-read", targets: ["phone-read"]),
    ],
    dependencies: [.package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.1")],
    targets: [
        .target(name: "CardReader", dependencies: [
            .product(name: "MLX", package: "mlx-swift"),
            .product(name: "MLXFast", package: "mlx-swift"),
            .product(name: "MLXNN", package: "mlx-swift"),
        ]),
        .executableTarget(name: "phone-read", dependencies: ["CardReader"]),
    ],
    swiftLanguageModes: [.v5])
