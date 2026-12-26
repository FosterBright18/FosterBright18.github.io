# Technical Interview Prep — Foster Bright

> Grounded strictly in verified engineering work—no invented metrics, no proprietary code captures.

## UNOMi Software Update & Emotion Engine (Pixel Pirate Studio)

**Q: Why does the UNOMi Unreal Engine plugin rely on an external server instead of running inference locally inside Unreal?**
A: Heavyweight acoustic and speech-emotion ML models—specifically Kaldi forced alignment for phoneme timings and an INT8-quantized Wav2Vec2 Speech Emotion Recognition (SER) model—would stall the Unreal Editor game thread and dramatically bloat plugin distribution if embedded locally. Instead, the Unreal Engine 5.8 C++ plugin sends requests asynchronously over HTTP/JSON to an external FastAPI backend hosted on Cloud Run that runs both models in parallel and returns lightweight JSON (`phoneme timings` + `emotionFrames`), which our C++ code bakes cleanly into Unreal `UAnimSequence` assets via `IAnimationDataController`.

**Q: Walk me through the Slate UI (`SFacialExpressionPanel`) and saved emotion presets.**
A: In Unreal Engine 5.8, I build and refine `SFacialExpressionPanel` declaratively in C++ Slate. It exposes name-aligned facial morph-target sliders and physics toggles across brows, eyes, cheeks, nose, ears, and mouth, plus a 14-preset emotion system that persists strength values and morph bindings to `EmotionPresets.json` so artists can load, preview, and blend saved expressions directly inside Unreal Editor.

**Q: Tell me about the toughest Unreal Engine C++ bugs you fixed on UNOMi.**
A: Four concrete fixes stand out:
1. **Async HTTP Callback Tab-Closure Crash:** Asynchronous HTTP responses were capturing raw pointers to Slate widgets. If a user closed the plugin tab before the Cloud Run response arrived, the callback dereferenced a destroyed widget and crashed Unreal Editor. Fixing widget lifetime/weak-pointer safety across async callbacks eliminated that crash.
2. **Numeric Version Checks:** Plugin update checks were comparing version strings lexicographically instead of numerically (which breaks on multi-digit versions like `1.10` vs `1.2`). I updated version checks to parse and compare numeric components.
3. **Morph Slider Name Alignment:** Aligned facial morph-target sliders by morph target name so controls bind reliably across character rigs.
4. **UE 5.8 Compilation Fixes:** Resolved `UTextureRenderTarget2D` compilation errors and stabilized animation export workflows.

**Q: How do Material UV-driven eye jitter mechanics work?**
A: Instead of rotating an eye mesh or keying extra bone transforms for subtle micro-saccades, UV-driven eye jitter shifts UV coordinates directly in the eye material shader during rendering, pairing smoothly with facial morph targets and lip-sync curves.

**Q: How does your team collaborate across Unreal Engine, Blender, Maya, and Cinema 4D?**
A: I work with ASU Capstone Team 2 (CSE 485) and Pixel Pirate Studio sponsor engineers using Git/GitHub (`UNOMi-Solutions/Unreal_Engine_Plugin`), Taiga for task tracking, and Discord and Zoom for day-to-day technical syncs.

---

## LibraryHorror (Unreal Engine 5.8, work in progress)

**Q: Who wrote the code?**
A: It was AI-assisted, and I say so up front. Claude Code wrote most of the C++ and Python and generated much of the art under my direction. I set the concept and art direction, wrote the requests, chose between options, playtested each stage, and reported bugs.

**Q: How does the enemy work?**
A: The Archivist has four states: dormant, patrol, investigate, and chase. It senses the player with a view cone, line-of-sight checks, and hearing. Hiding only works if it did not see you hide.

**Q: How are the puzzles structured?**
A: There are two reusable rules, "correct order" and "correct position". The candle, painting, and seal puzzles build on them, so a new puzzle can use the same system.

**Q: What performance did you measure?**
A: 60 FPS at 1920x1200 on an RTX 4050 laptop in 14 standing benchmark views. Running and chases have not been measured, so I do not claim a constant 60 FPS.

**Q: Is everything in it original?**
A: No. Some textures and models are free assets from Poly Haven and ambientCG, the fonts are from Google Fonts, the detective's head is from Epic, and the project started from Epic's template.

> Learn two systems well before an interview. The enemy AI and the puzzles are good choices.

---

## Real-Time Surf Report (`surf-report`)

**Q: How do you handle multiple external APIs across 114 surf breaks without sluggish loads?**
A: I fetch Open-Meteo Marine, Open-Meteo Weather, and NOAA CO-OPS Tides concurrently with `Promise.all` and store normalized results behind a 20-minute `localStorage` TTL cache, computing wave energy (`H^2 * T`), swell/wind alignment ratings, wetsuit advice, and custom HTML5 Canvas charts.

**Q: How does the wave simulation work?**
A: It is one 3D mesh in Three.js: a wave cross-section repeated down the line, with each slice at a later stage of breaking. Height, period, and seabed slope give the Iribarren number, `slope / sqrt(H / L0)` with `L0 = g T^2 / 2 pi`. Below 0.4 the wave spills, above 2.0 it surges, and in between it plunges. Wind and tide then change how hollow it gets. It is a shape model, not a fluid simulation, which is why it runs live in a browser.

**Q: What was the hardest part of the wave?**
A: Keeping the barrel hollow. The landing lip first filled the tube with foam, so the throw and the collapse became two separate stages.

---

## Frogify

**Q: Why use `AudioContext.currentTime` instead of `requestAnimationFrame` deltas?**
A: Frame deltas drift when frames drop. `AudioContext.currentTime` reads the audio hardware clock, so notes and the +/-38 ms PERFECT window stay locked to the song.

**Q: How are charts generated?**
A: One FFT pass measures rising energy (spectral flux) in four separate frequency bands. Adaptive thresholds pick the onsets, and they snap to an estimated beat grid for Easy, Normal, and Hard.
