# Third-Party Notices

The application distributes JavaScript/WebAssembly artifacts built exclusively from pinned official upstream repositories under OSI-approved permissive or public-domain licenses. Exact source commits, build recipes, in-repo patches, artifact sizes, and SHA-256 hashes are recorded in `docs/wasm-provenance.json`; the component inventory is also available as `docs/wasm-sbom.cdx.json`.

| Component | License / notice | Source license file |
|---|---|---|
| ASTC Encoder (`ARM-software/astc-encoder`, full `astc` & decode-only `astc-decoder`) | Apache-2.0 | `third_party/astc_encoder/LICENSE.txt` |
| Basis Universal (`BinomialLLC/basis_universal`) | Apache-2.0; Binomial LLC NOTICE applies | `third_party/basis_universal/LICENSE`, `third_party/basis_universal/NOTICE` |
| BC6H Encoder (`0xc0de/bc6h_enc`) | MIT (derived from DirectXTex) | `third_party/bc6h_enc/LICENSE` |
| BCDEC Decoder (`iOrange/bcdec`, BC1–BC7 / signed BC4–BC5 / BC6H) | MIT selected from the upstream dual-license option | `third_party/bcdec/LICENSE` |
| BCN Encoder/Decoder (`richgel999/bc7enc`) | MIT selected from the upstream dual-license option | `third_party/bcnenc/LICENSE` |
| Crunch (`BinomialLLC/crunch`, full `crunch` & decode-only `crunch-decoder`) | Public-domain dedication with fallback clauses | `third_party/crunch/license.txt` |
| Detex (`hglm/detex`, standalone `etc-decoder` & ETC/EAC decoder in `etc`) | ISC | `third_party/detex/LICENSE` |
| Etc2Comp (`google/etc2comp`, ETC/EAC encoder) | Apache-2.0 | `third_party/etc2comp/LICENSE` |
| Google Image Compression (`google/image-compression`, PVRTC1 2bpp encoder) | Apache-2.0 | `third_party/google_image_compression/LICENSE` |
| KTX-Software / libktx (`KhronosGroup/KTX-Software`) | Apache-2.0 (built with `LIBKTX_FEATURE_ETC_UNPACK=OFF`; Ericsson `etcdec.cxx` is excluded from compiled artifacts) | `third_party/ktx_software/LICENSE.md`, `third_party/ktx_software/LICENSES/`, `third_party/ktx_software/.reuse/dep5` |
| PowerVR Native_SDK / PVRCore (`powervr-graphics/Native_SDK`) | MIT | `third_party/pvr_sdk/LICENSE.md` |
| PVRTC Compressor (`FrozenStormInteractive/pvrtc-compressor`) | BSD-3-Clause | `third_party/pvrtc_compressor/LICENSE.TXT` |
| Emscripten SDK (build tool only) | MIT | `third_party/emsdk/LICENSE` |

Basis Universal notice: Copyright 2016–2026 Binomial LLC. All rights reserved except as granted under Apache-2.0. Modified redistributed source files must carry prominent modification notices as required by Apache-2.0 section 4(b).

BC6H encoder notice: `bc6h_enc` (https://github.com/0xc0de/bc6h_enc), Copyright (c) 2022 Alexander Samusev, MIT License, based on DirectXTex `BC6HBC7.cpp`.

Detex notice: Copyright (c) 2015 Harm Hanemaaijer, ISC License (`third_party/detex/LICENSE`). Built with a minimal in-repo patch (`scripts/wasm/patches/detex/0001-signed-eac-base-minus128.patch`) to clamp signed EAC `base_codeword == -128` to `-127` per the Khronos OpenGL ES 3.0 / Data Format Specification.

Etc2Comp notice: Copyright 2015 The Etc2Comp Authors, Apache-2.0 (`third_party/etc2comp/LICENSE`). Built with an in-repo patch (`scripts/wasm/patches/etc2comp/0001-emscripten-single-thread-and-signed-eac.patch`) for single-threaded Emscripten compilation and Khronos-compliant signed EAC encoding.

PowerVR Native_SDK notice: Copyright (c) Imagination Technologies Limited, MIT License (`third_party/pvr_sdk/LICENSE.md`).

PVRTC Compressor notice: Copyright 2014 Jeffrey Lim, BSD-3-Clause (`third_party/pvrtc_compressor/LICENSE.TXT`). The copyright notice, license conditions, and disclaimer must be reproduced with binary distributions. The author's name may not be used for endorsement without prior written permission.

KTX-Software notice: Compiled via `scripts/wasm/native/ktx2/CMakeLists.txt` with `-DLIBKTX_FEATURE_ETC_UNPACK=OFF`, ensuring Ericsson's non-OSI `external/etcdec/etcdec.cxx` is never compiled into `public/assets/wasm/ktx2/libktx.wasm`. See `third_party/ktx_software/LICENSE.md` and `.reuse/dep5` for the complete per-file inventory of remaining KTX-Software sources.

This file is an attribution and provenance index, not legal advice. The complete pinned license texts control.
