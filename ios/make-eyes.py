"""Puts the handwriting readers' model into the form Apple's Neural Engine runs, and the app's files in order for it.

    PYTHON ios/make-eyes.py MODEL [OUT]        (PYTHON with coremltools 9; takes about a minute)

MODEL is the model.safetensors ios/pack-readers.py writes, OUT the app's readers/glm. Makes, for CardReader's Eyes.swift:
  eyes-a, eyes-b  the picture half, 12 layers each, for pictures of 640 and of 1040 pieces
  text-a, text-b  the text half, 8 layers each, for 320 words: a picture of 1040 pieces with its question is 272, and the longest
                  answer 48; one of 640 leaves room to try every number of one and two digits at once (Eyes.swift)
  shared.json     where in those files the large weights are: the graphics chip reads them there too, for large
                  pictures, and for everything on iOS 17
  model.safetensors  the weights that are not in them
iOS keeps a prepared copy of a file's weights for each size, 0.4 GB a file, on the phone and in memory while it is loaded
(where the app's own count does not show it), so there are as few sizes as will do.
Add-ons are inputs, so that one file serves all readers. The maths is Model.swift's.
"""
import hashlib, json, re, shutil, struct, subprocess, sys, tempfile
from pathlib import Path

import coremltools as ct
import numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types
from coremltools.models.utils import MultiFunctionDescriptor, save_multifunction

PIECES, WORDS, RANK = [640, 1040], 320, 64
source = Path(sys.argv[1])
out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).parent / "SurfriderDataCards/readers/glm"
f16 = lambda a: np.asarray(a, np.float16)

with open(source, "rb") as f:
    size = struct.unpack("<Q", f.read(8))[0]
    head = json.loads(f.read(size))
head.pop("__metadata__", None)
raw = np.memmap(source, np.uint8, "r", offset=8 + size)


def weight(name):
    x = head[name]
    assert x["dtype"] == "BF16", name
    a, b = x["data_offsets"]
    return (np.array(raw[a:b]).view(np.uint16).astype(np.uint32) << 16).view(np.float32).reshape(x["shape"])


shared = {}  # the large weights as they are in the files: a fingerprint of the numbers -> name, shape, heads


def layer(x, name, fed, short, heads=0):
    """A matrix, and the add-on beside it: x + b(a(x))."""
    w = weight(name + ".weight")
    if heads:  # each head's even places, then its odd ones: see `turned`
        w = w.reshape(heads, w.shape[0] // heads // 2, 2, -1).transpose(0, 2, 1, 3).reshape(w.shape)
    w = f16(w)
    shared[hashlib.sha1(w.tobytes()).hexdigest()] = (name + ".weight", w.shape, heads)
    bias = {"bias": f16(weight(name + ".bias"))} if name + ".bias" in head else {}
    y = mb.conv(x=x, weight=w[:, :, None, None], pad_type="valid", **bias)
    small = mb.matmul(x=fed[short + "_a"], y=mb.transpose(x=x, perm=[0, 2, 1, 3]))
    return mb.add(x=y, y=mb.transpose(x=mb.matmul(x=fed[short + "_b"], y=small), perm=[0, 2, 1, 3]))


def rms(x, name):
    """The largest is taken out first: squares overflow in 16 bits."""
    top = mb.maximum(x=mb.reduce_max(x=mb.abs(x=x), axes=[1], keep_dims=True), y=np.float16(1e-3))
    y = mb.real_div(x=x, y=top)
    mean = mb.reduce_mean(x=mb.mul(x=y, y=y), axes=[1], keep_dims=True)
    return mb.mul(x=mb.mul(x=y, y=mb.rsqrt(x=mean)), y=f16(weight(name + ".weight")).reshape(1, -1, 1, 1))


V, T = "model.visual.", "model.language_model."
SEEING = [("attn.qkv", "qkv"), ("attn.proj", "proj"), ("mlp.gate_proj", "gate_proj"), ("mlp.up_proj", "up_proj"), ("mlp.down_proj", "down_proj")]
MERGER = ["proj", "gate_proj", "up_proj", "down_proj"]
WRITING = [("self_attn.q_proj", "q"), ("self_attn.k_proj", "k"), ("self_attn.v_proj", "v"), ("self_attn.o_proj", "o"), ("mlp.gate_up_proj", "gate"), ("mlp.down_proj", "down")]


def eyes(n, first, last):
    def program(x, cos, sin, **fed):
        if first == 0:
            w = f16(weight(V + "patch_embed.proj.weight").reshape(1024, -1)[:, :, None, None])
            x = mb.conv(x=x, weight=w, bias=f16(weight(V + "patch_embed.proj.bias")), pad_type="valid")
        for i in range(first, last):
            p = f"{V}blocks.{i}."
            parts = mb.split(x=layer(rms(x, p + "norm1"), p + "attn.qkv", fed, f"l{i}_qkv"), num_splits=3, axis=1)
            q, k, v = (mb.reshape(x=t, shape=[16, 64, 1, n]) for t in parts)

            def turned(t):
                a, b = mb.split(x=t, num_splits=2, axis=1)
                other = mb.concat(values=[mb.mul(x=b, y=np.float16(-1)), a], axis=1)
                return mb.reshape(x=mb.add(x=mb.mul(x=t, y=cos), y=mb.mul(x=other, y=sin)), shape=[1, 16, 64, n])

            q, k = turned(rms(q, p + "attn.q_norm")), turned(rms(k, p + "attn.k_norm"))
            at = mb.softmax(x=mb.mul(x=mb.matmul(x=q, y=k, transpose_x=True), y=np.float16(0.125)), axis=-1)
            o = mb.matmul(x=mb.reshape(x=v, shape=[1, 16, 64, n]), y=at, transpose_y=True)
            x = mb.add(x=x, y=layer(mb.reshape(x=o, shape=[1, 1024, 1, n]), p + "attn.proj", fed, f"l{i}_proj"))
            h = rms(x, p + "norm2")
            h = mb.mul(x=mb.silu(x=layer(h, p + "mlp.gate_proj", fed, f"l{i}_gate_proj")), y=layer(h, p + "mlp.up_proj", fed, f"l{i}_up_proj"))
            x = mb.add(x=x, y=layer(h, p + "mlp.down_proj", fed, f"l{i}_down_proj"))
        if last == 24:
            x = rms(x, V + "post_layernorm")
            w = f16(weight(V + "downsample.weight").reshape(1536, 1024, 1, 4))
            x = mb.conv(x=x, weight=w, bias=f16(weight(V + "downsample.bias")), strides=[1, 4], pad_type="valid")
            norm = {"gamma": f16(weight(V + "merger.post_projection_norm.weight")), "beta": f16(weight(V + "merger.post_projection_norm.bias"))}
            x = mb.transpose(x=layer(x, V + "merger.proj", fed, "merger_proj"), perm=[0, 3, 2, 1])
            x = mb.gelu(x=mb.transpose(x=mb.layer_norm(x=x, axes=[-1], epsilon=np.float16(1e-5), **norm), perm=[0, 3, 2, 1]), mode="EXACT")
            x = mb.mul(x=mb.silu(x=layer(x, V + "merger.gate_proj", fed, "merger_gate_proj")), y=layer(x, V + "merger.up_proj", fed, "merger_up_proj"))
            x = layer(x, V + "merger.down_proj", fed, "merger_down_proj")
        return mb.identity(x=x, name="out")

    names = {f"l{i}_{short}": f"{V}blocks.{i}.{m}" for i in range(first, last) for m, short in SEEING}
    if last == 24:
        names |= {"merger_" + m: f"{V}merger.{m}" for m in MERGER}
    return model(program, {"x": (1, 1176 if first == 0 else 1024, 1, n), "cos": (1, 64, 1, n), "sin": (1, 64, 1, n)}, names)


def text(n, first, last):
    """`mask`: words x words, 0 where the first may look at the second and -30000 where not."""

    def program(x, cos, sin, mask, **fed):
        def turned(t):  # 8, heads that share a key, 128, words
            even, odd = mb.split(x=t, num_splits=2, axis=2)
            return mb.concat(values=[mb.sub(x=mb.mul(x=even, y=cos), y=mb.mul(x=odd, y=sin)), mb.add(x=mb.mul(x=odd, y=cos), y=mb.mul(x=even, y=sin))], axis=2)

        for i in range(first, last):
            p = f"{T}layers.{i}."
            h = rms(x, p + "input_layernorm")
            q = turned(mb.reshape(x=layer(h, p + "self_attn.q_proj", fed, f"l{i}_q", 16), shape=[8, 2, 128, n]))
            k = turned(mb.reshape(x=layer(h, p + "self_attn.k_proj", fed, f"l{i}_k", 8), shape=[8, 1, 128, n]))
            v = mb.reshape(x=layer(h, p + "self_attn.v_proj", fed, f"l{i}_v"), shape=[8, 1, 128, n])
            at = mb.mul(x=mb.matmul(x=q, y=mb.concat(values=[k, k], axis=1), transpose_x=True), y=np.float16(128**-0.5))
            o = mb.matmul(x=mb.concat(values=[v, v], axis=1), y=mb.softmax(x=mb.add(x=at, y=mask), axis=-1), transpose_y=True)
            o = layer(mb.reshape(x=o, shape=[1, 2048, 1, n]), p + "self_attn.o_proj", fed, f"l{i}_o")
            x = mb.add(x=x, y=rms(o, p + "post_self_attn_layernorm"))
            gate, up = mb.split(x=layer(rms(x, p + "post_attention_layernorm"), p + "mlp.gate_up_proj", fed, f"l{i}_gate"), num_splits=2, axis=1)
            x = mb.add(x=x, y=rms(layer(mb.mul(x=mb.silu(x=gate), y=up), p + "mlp.down_proj", fed, f"l{i}_down"), p + "post_mlp_layernorm"))
        return mb.identity(x=x, name="out")

    names = {f"l{i}_{short}": f"{T}layers.{i}.{m}" for i in range(first, last) for m, short in WRITING}
    return model(program, {"x": (1, 1536, 1, n), "cos": (1, 1, 64, n), "sin": (1, 1, 64, n), "mask": (1, 1, n, n)}, names)


def model(program, inputs, names):
    """`names`: the add-ons' short names, and the layers they belong to."""
    for short, name in names.items():
        high, wide = head[name + ".weight"]["shape"]
        inputs |= {short + "_a": (1, 1, RANK, wide), short + "_b": (1, 1, high, RANK)}
    made = {"program": program}  # the builder wants a function that names its inputs
    exec(f"def named({', '.join(inputs)}): return program({', '.join(f'{k}={k}' for k in inputs)})", made)
    specs = [mb.TensorSpec(shape, types.fp16) for shape in inputs.values()]
    built = mb.program(input_specs=specs, opset_version=ct.target.iOS18)(made["named"])
    return ct.convert(built, convert_to="mlprogram", minimum_deployment_target=ct.target.iOS18, compute_units=ct.ComputeUnit.CPU_AND_NE,
                      compute_precision=ct.precision.FLOAT16, skip_model_load=True)


places = {}
out.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as t:
    t = Path(t)
    for name, make, sizes, first, last in [("eyes-a", eyes, PIECES, 0, 12), ("eyes-b", eyes, PIECES, 12, 24), ("text-a", text, [WORDS], 0, 8), ("text-b", text, [WORDS], 8, 16)]:
        both = MultiFunctionDescriptor()
        for n in sizes:
            make(n, first, last).save(str(t / f"{name}-{n}.mlpackage"))
            both.add_function(str(t / f"{name}-{n}.mlpackage"), src_function_name="main", target_function_name=f"p{n}")
        both.default_function_name = f"p{sizes[0]}"
        save_multifunction(both, str(t / f"{name}.mlpackage"))
        subprocess.run(["xcrun", "coremlcompiler", "compile", t / f"{name}.mlpackage", t], check=True, stdout=subprocess.DEVNULL)
        compiled = out / f"{name}.mlmodelc"
        shutil.rmtree(compiled, ignore_errors=True)
        shutil.move(t / f"{name}.mlmodelc", compiled)
        file = np.memmap(compiled / "weights/weight.bin", np.uint8, "r")
        for shape, at in set(re.findall(r'tensor<fp16, \[([\d, ]+)\]>\(BLOBFILE\(path = string\("[^"]*"\), offset = uint64\((\d+)\)', (compiled / "model.mil").read_text())):
            # A note of 64 bytes, whose last two numbers of use are how long the weight is and where it starts.
            length, start = np.array(file[int(at) + 8:int(at) + 24]).view(np.uint64)
            found = shared.get(hashlib.sha1(file[int(start):int(start + length)].tobytes()).hexdigest())
            if found:
                places[found[0]] = {"file": f"{name}.mlmodelc/weights/weight.bin", "at": int(start), "shape": list(found[1]), "heads": found[2]}
        print(name, len(places), "weights found so far")

assert set(places) == {n for n, _, _ in shared.values()}, "a weight is not where it should be"
(out / "shared.json").write_text(json.dumps(places))
kept, at, body = {}, 0, []
for name, x in head.items():
    if name not in places:
        a, b = x["data_offsets"]
        kept[name] = {**x, "data_offsets": [at, at + b - a]}
        at += b - a
        body.append((a, b))
note = json.dumps(kept).encode()
note += b" " * (-len(note) % 8)
with open(out / "small.part", "wb") as f:
    f.write(struct.pack("<Q", len(note)) + note)
    for a, b in body:
        f.write(raw[a:b].tobytes())
(out / "small.part").replace(out / "model.safetensors")
print(f"{sum(p.stat().st_size for p in out.rglob('*') if p.is_file()) / 1e9:.2f} GB in {out}")
