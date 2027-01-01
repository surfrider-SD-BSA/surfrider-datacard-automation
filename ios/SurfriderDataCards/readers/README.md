The handwriting readers' files. None of them are in git; a build without them works, but reads worse.

`glm/` (1.8 GB): the readers the app uses (Tally/HandReaders.swift): GLM-OCR and nine add-ons trained on the chapter's
cards. They need an iPhone with about 3.3 GB of memory free for the app. Put them here before an iOS build with

    python ios/pack-readers.py MODELS FIXED
    mv ios/SurfriderDataCards/readers/glm/model.safetensors MODEL
    python ios/make-eyes.py MODEL

The second script makes the files for the Neural Engine (`eyes-*`, `text-*`, `shared.json`) and a smaller `model.safetensors`.
MODEL is any place outside this folder. Without those files the graphics chip does all the reading: three times as slow or more, and the phone gets hot.

`*.onnx` folders: the older readers (Tally/OtherReaders.swift), for phones without that memory. Built by

    python scripts/export-readers.py

The whole app must stay under Apple's 4 GB.
