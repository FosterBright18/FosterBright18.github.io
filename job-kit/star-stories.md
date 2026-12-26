# STAR Stories — Foster Bright

> Metric placeholders (`[METRIC PLACEHOLDER]`) are left intentionally blank—only fill in numbers you have personally measured.

## 1. UNOMi Emotion Engine & Unreal Engine 5.8 Plugin (Pixel Pirate Studio)
- **Situation**: As a Software Engineering Intern and ASU Senior Capstone developer (Capstone Team 2) with Pixel Pirate Studio, our team is building updates for the UNOMi Emotion Engine—an AI-powered facial animation system that maps acoustic prosody and speech-emotion recognition probabilities to 3D character morph targets across Unreal Engine, Blender, Maya, and Cinema 4D workflows.
- **Task**: Build and stabilize C++ Unreal Engine 5.8 plugin features in `UNOMi-Solutions/Unreal_Engine_Plugin`, including artist-facing Slate UI controls (`SFacialExpressionPanel`), facial morph-target sliders, preset emotion shape blends, Material UV-driven eye jitter mechanics, and Unreal Editor lifecycle stability.
- **Action**: Implemented and refined Slate UI widgets in C++ to expose facial morph-target sliders and preset emotion blends directly inside Unreal Editor; worked on Material UV offset logic for realistic eye jitter behavior alongside lip-sync animation handling and animation data export workflows; tracked down and fixed plugin update-check behavior and editor crashes triggered when closing the plugin's UI tab; coordinated reviews and milestones with teammates and sponsor engineers via Git/GitHub, Taiga, Discord, and Zoom.
- **Result**: Delivered working Unreal Engine 5.8 C++ plugin UI, animation control features, and editor stability fixes aligned with the cross-DCC Emotion Engine workflow (`[METRIC PLACEHOLDER — e.g., number of PRs merged or bugs closed if verified]`).

## 2. LibraryHorror (Unreal Engine 5.8, AI-assisted, work in progress)
- **Situation**: I wanted to make a complete first-person horror game loop on my own, with Claude Code as my AI development partner.
- **Task**: Direct the design, look, and priorities, and keep the game playable and fast on a laptop.
- **Action**: Designed the loop of exploration, clue books, three puzzles, a stalking enemy, hiding, and an escape. Chose between options, playtested each stage, and reported bugs. Set a 60 FPS goal and had a built-in benchmark compare settings from fixed cameras.
- **Result**: A playable work in progress that reached 60 FPS at 1920x1200 on an RTX 4050 laptop in 14 standing benchmark views, backed by 155 scripted gameplay checks. Running and chases have not been measured.

## 3. Frogify
- **Situation**: Charting songs by hand is slow, and rhythm games that count frames drift out of sync with the audio.
- **Task**: Make a browser rhythm game that charts any song and stays in time.
- **Action**: Used one FFT pass with spectral flux over four separate bands, adaptive thresholds, and beat-grid quantization to build Easy, Normal, and Hard charts. Took song position only from `AudioContext.currentTime`.
- **Result**: Published a playable 3D game at `fosterbright18.github.io/frogify/` with five built-in songs and a +/-38 ms PERFECT window (`[METRIC PLACEHOLDER]`).

## 4. Real-Time Surf Report & Marine Forecast Dashboard
- **Situation**: Checking surf conditions often requires cross-referencing separate swell, wind, and tide sources while avoiding redundant API calls.
- **Task**: Combine live marine, weather, and tide data into clear ratings and custom charts in a lightweight static web app, and show what the forecast wave would look like.
- **Action**: Built parallel API fetching (`Promise.all`) across Open-Meteo Marine/Weather APIs and NOAA CO-OPS Tides and Currents behind a 20-minute `localStorage` TTL cache. Computed wave energy (`kJ` proportional to `H^2 * T`), swell/wind alignment ratings, a wetsuit advisor, a transparent heuristic crowd estimator, and custom HTML5 Canvas tide and 7-day forecast charts. Added a real-time 3D breaking-wave simulation in Three.js and GLSL whose shape follows the Iribarren number.
- **Result**: Deployed a responsive live marine forecast dashboard on GitHub Pages (`fosterbright18.github.io/surf-report/`) that turns multi-source hourly series into readable forecasts (`[METRIC PLACEHOLDER]`).
