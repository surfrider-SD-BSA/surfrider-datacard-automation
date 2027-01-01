//
//  Credits — what the app is built on, and the licences that ask to be named.
//
//  Reached from the version line on the first screen. First whose project it
//  is: an Eagle Scout service project. Every entry in the list below is a
//  condition of a licence, so an entry comes out only when what it credits
//  does: the handwriting readers (GLM-OCR, MIT) and what runs them (MLX, MIT),
//  and the ones older phones use (Microsoft TrOCR, ONNX Runtime, both MIT).
//

import SwiftUI

struct CreditsScreen: View {
    @Environment(\.dismiss) private var dismiss

    private struct Credit: Identifiable {
        let name: String
        let what: String
        let licence: String
        let link: String
        var id: String { name }
    }

    private let credits = [
        Credit(
            name: "GLM-OCR",
            what: "The handwriting readers are Z.ai's GLM-OCR, trained further on the chapter's own cards.",
            licence: "MIT License. Copyright (c) Z.ai.",
            link: "https://huggingface.co/zai-org/GLM-OCR"
        ),
        Credit(
            name: "MLX",
            what: "Runs them on this phone. The code that reads with GLM-OCR follows the one in MLX Swift LM.",
            licence: "MIT License. Copyright (c) 2023 ml-explore. Copyright (c) 2024 ml-explore.",
            link: "https://github.com/ml-explore/mlx-swift"
        ),
        Credit(
            name: "TrOCR",
            what: "On a phone without the memory for GLM-OCR, the readers are Microsoft's TrOCR models, trained further on the chapter's own cards.",
            licence: "MIT License. Copyright (c) Microsoft Corporation.",
            link: "https://github.com/microsoft/unilm/tree/master/trocr"
        ),
        Credit(
            name: "ONNX Runtime",
            what: "Runs those.",
            licence: "MIT License. Copyright (c) Microsoft Corporation.",
            link: "https://github.com/microsoft/onnxruntime"
        ),
    ]

    var body: some View {
        ScreenBody {
            NavBar(back: "Cleanups") { dismiss() }

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text("Credits")
                        .font(Nocturne.Face.title(30))
                        .tracking(-0.3)
                        .foregroundStyle(Nocturne.text)
                        .padding(.bottom, 8)
                    Text("Everything is read on this phone. These are the open models and data that make that possible.")
                        .font(Nocturne.Face.body(14))
                        .foregroundStyle(Nocturne.text(60))
                        .padding(.bottom, 18)

                    VStack(alignment: .leading, spacing: 6) {
                        SectionLabel(text: "Eagle Scout project")
                        Text("This app is an Eagle Scout service project, made for the volunteers who count what they pick up at beach cleanups.")
                            .font(Nocturne.Face.body(14))
                            .foregroundStyle(Nocturne.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 22)

                    ForEach(credits) { credit in
                        VStack(alignment: .leading, spacing: 6) {
                            SectionLabel(text: credit.name)
                            Text(credit.what)
                                .font(Nocturne.Face.body(14))
                                .foregroundStyle(Nocturne.text)
                            Text(credit.licence)
                                .font(Nocturne.Face.body(13))
                                .foregroundStyle(Nocturne.text(60))
                            if let url = URL(string: credit.link) {
                                Link(credit.link, destination: url)
                                    .font(Nocturne.Face.body(13))
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 22)
                    }

                    Text(Self.mit)
                        .font(Nocturne.Face.body(11))
                        .foregroundStyle(Nocturne.text(45))
                        .padding(.bottom, 40)
                }
                .pageMargin()
            }
        }
        .navigationBarBackButtonHidden()
    }

    /// The MIT licence asks for its notice to travel with the software.
    private static let mit = """
        MIT License

        Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

        The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

        THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
        """
}
