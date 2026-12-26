// Single source of truth. The 3D signage, UNOMi and LibraryHorror galleries, page view, printable resume, and text download all read this.
// Anything in [BRACKETS] is a placeholder to fill in. Nothing here is a measured claim unless you add one.
export const C = {
  name: 'Foster Bright',
  title: 'Software Engineer & Game Systems Developer',
  loc: 'South Pasadena, California',
  phone: '(323) 804-3126',
  gh: 'https://github.com/FosterBright18',
  site: 'https://fosterbright18.github.io/',
  email: 'fosterbright18@gmail.com',
  linkedin: 'https://www.linkedin.com/in/foster-bright-284533359/',
  // Live anonymous multiplayer presence via Firebase Realtime Database
  multiplayerWs: 'https://mywesbite-60d3a-default-rtdb.firebaseio.com',
  summary: 'Computer Science (Software Engineering) senior at Arizona State University. I build Unreal Engine 5.8 C++ editor plugins communicating with external AI inference servers (UNOMi Emotion Engine). My projects include a first-person horror game in Unreal Engine 5.8, a surf forecast with a 3D breaking-wave simulation, and a browser rhythm game.',
  facts: [
    ['Location', 'South Pasadena, California'],
    ['Graduation', 'Expected 2027 (B.S. Computer Science, Software Engineering, ASU)'],
    ['Role interests', 'Software Engineering, Game Systems & Tools'],
    ['Availability', 'May 2027'],
    ['Work authorization', 'Authorized to work in the U.S.'],
    ['Contact', 'fosterbright18@gmail.com (business cards in the contact office)']
  ],
  edu: {
    school: 'Arizona State University',
    loc: 'Tempe, AZ',
    degree: 'B.S. Computer Science (Software Engineering)',
    dates: 'Aug 2023 – Expected May 2027',
    note: 'Senior standing. Expected graduation 2027.'
  },
  job: {
    role: 'Software Engineering Intern and ASU Senior Capstone (CSE 485)',
    org: 'UNOMi Software Update (Emotion Engine), Pixel Pirate Studio',
    loc: 'Remote / Tempe, AZ',
    dates: 'Sept 2026 to Present',
    shortDates: 'Sept 2026 - Present',
    context: 'The UNOMi Emotion Engine automates 3D character facial expressions from speech. Because heavyweight acoustic and speech-emotion ML models cannot run inside the Unreal Editor game thread without stalling frame times or bloating plugin distribution, the Unreal Engine 5.8 C++ plugin offloads inference asynchronously over HTTP/JSON to an external FastAPI backend on Cloud Run.',
    architecture: [
      'UE 5.8 C++ Editor Module sends audio/requests asynchronously over HTTP to an external FastAPI server running on Cloud Run.',
      'External server runs Kaldi forced alignment (phoneme timings / visemes) and an INT8-quantized Wav2Vec2 Speech Emotion Recognition (SER) model in parallel.',
      'Structured JSON payloads (phoneme timings + emotionFrames probabilities) return to Unreal Engine, where C++ maps curves and bakes them directly into UAnimSequence assets via IAnimationDataController.'
    ],
    fixes: [
      'Async HTTP / Tab-Closure Crash Fix: Resolved Unreal Editor crashes where asynchronous HTTP callbacks captured raw pointers to Slate UI widgets that had already been destroyed when a user closed the plugin tab.',
      'Numeric Version Checks: Replaced fragile string-based version comparisons in plugin update checks with proper numeric version parsing.',
      'Morph Slider Name Alignment: Aligned facial morph-target sliders cleanly by morph target name across rigged meshes.',
      'UE 5.8 Build & Rendering Fixes: Resolved UTextureRenderTarget2D compilation errors and stabilized animation data export workflows.'
    ],
    bullets: [
      'Build and test C++ editor module functionality for an Unreal Engine 5.8 plugin (UNOMi-Solutions/Unreal_Engine_Plugin) communicating asynchronously over HTTP/JSON with an external Cloud Run FastAPI backend running Kaldi forced alignment and an INT8-quantized Wav2Vec2 SER model in parallel.',
      'Bake returned phoneme timings and emotionFrames curves into Unreal UAnimSequence assets via IAnimationDataController, alongside Material UV-driven eye jitter mechanics and lip-sync animation handling.',
      'Implement and refine C++ Slate UI components, including SFacialExpressionPanel with name-aligned facial morph-target sliders, physics toggles (brows, eyes, cheeks, nose, ears, mouth), and 14 preloaded/saved emotion presets persisted to EmotionPresets.json.',
      'Diagnose and fix critical Unreal Editor stability issues, including raw-pointer crashes in async HTTP callbacks on UI tab closure, numeric version comparison in plugin update checks, and UTextureRenderTarget2D compilation errors.',
      'Collaborate with ASU Capstone Team 2 and Pixel Pirate Studio sponsor engineers across Unreal Engine 5.8, Blender, Maya, and Cinema 4D workflows using Git/GitHub, Taiga, Discord, and Zoom.'
    ]
  },
  // Four video showcase bays in the UNOMi room. Drop your .mp4 files into assets/unomi/ with these exact names.
  unomiMedia: [
    {
      id: 'morph-sliders',
      slot: 'VIDEO 01 / 04',
      type: 'video',
      src: 'assets/unomi/morph-sliders.mp4',
      title: 'Morph-Target Sliders · Live Rig',
      subtitle: 'SFacialExpressionPanel Driving 3D Facial Morphs',
      caption: 'Live Unreal Engine 5.8 capture moving the character rig in real time via name-aligned C++ Slate UI morph-target sliders and physics toggles across brows, eyes, cheeks, nose, ears, and mouth.'
    },
    {
      id: 'saved-emotions',
      slot: 'VIDEO 02 / 04',
      type: 'video',
      src: 'assets/unomi/saved-emotions.mp4',
      title: 'Preloaded Saved Emotions',
      subtitle: '14 Emotion Presets via EmotionPresets.json',
      caption: 'Opening and applying preloaded saved emotion presets stored in EmotionPresets.json (strength values + morph target bindings) directly inside the Unreal Engine 5.8 editor panel.'
    },
    {
      id: 'speaking-emotions-1',
      slot: 'VIDEO 03 / 04',
      type: 'video',
      src: 'assets/unomi/speaking-emotions-1.mp4',
      title: 'Final Output I · Speaking with Emotions',
      subtitle: 'External FastAPI Server (Kaldi + Wav2Vec2) -> UAnimSequence',
      caption: 'End-to-end character dialogue generated by the external Cloud Run FastAPI inference server (parallel Kaldi forced alignment + INT8 Wav2Vec2 SER) and baked into a UAnimSequence via IAnimationDataController.'
    },
    {
      id: 'speaking-emotions-2',
      slot: 'VIDEO 04 / 04',
      type: 'video',
      src: 'assets/unomi/speaking-emotions-2.mp4',
      title: 'Final Output II · Full Emotional Performance',
      subtitle: 'Speech-Driven Expressions, Lip Sync & Material UV Eye Jitter',
      caption: 'Second full speaking performance demonstrating emotional transitions, synchronized lip sync, and Material UV-driven eye jitter running live inside Unreal Engine 5.8.'
    }
  ],
  projects: [
    {
      id: 'libraryhorror',
      name: 'LibraryHorror',
      dates: 'Dec 2026',
      short: 'A first-person horror game set in a decaying gothic library, made in Unreal Engine 5.8. Playable work in progress.',
      about: 'You play a detective searching for M. Hale, a missing archivist. Clues are hidden in six readable case files: old printed books, handwritten letters and typed police reports. They help you solve candle, painting and seal puzzles while the Archivist hunts you by sight and sound.',
      credits: [
        'I directed the design, look and priorities, playtested the builds, and used Claude Code as my AI development partner for the C++, Python tools and generated art.',
        'Some textures and models are free assets from Poly Haven and ambientCG, the fonts are from Google Fonts, the detective\'s head is from Epic, and the project started from Epic\'s template.'
      ],
      stack: ['Unreal Engine 5.8', 'C++', 'Python', 'UMG', 'AI Perception', 'NavMesh'],
      top: 5, // bullets shown on the one-page resume
      bullets: [
        'Directed AI-assisted development (Claude Code) of a first-person horror game in Unreal Engine 5.8, with about 7,500 lines of game-specific C++ and 5,600 lines of Python tools.',
        'Designed a full gameplay loop: exploration, clue books, three puzzles, a stalking enemy, hiding and an escape.',
        'Set a 60 FPS goal and reached it at 1920x1200 on an RTX 4050 laptop in 14 standing benchmark views, using dynamic resolution and tuned lighting and shadows.',
        'Used a Python pipeline that generates the map, models, textures, sounds and navigation, so the level can be rebuilt with one command.',
        'Playtested each stage, reported bugs and set priorities, backed by 155 scripted gameplay checks.'
      ],
      features: [
        ['World', 'A rotunda, three wings (Hall of Vespers, Map Gallery, Index Stacks), back passages and an exit, with 84 bookshelves.'],
        ['Enemy AI', 'Four states: dormant, patrol, investigate and chase. It has a view cone, line-of-sight checks and hearing, and hiding fails if it sees you do it.'],
        ['Puzzles', 'Reusable rules for "correct order" and "correct position", so new puzzles can share the same system.'],
        ['Reading', 'Page-turning books in three styles, with engraved drawings and highlighted clue words.'],
        ['Player', 'Trench coat, gloves, fedora, and a torch arm that follows your view and lowers when you read or hide.'],
        ['Graphics menu', '16 options and four presets, with a recommended preset based on graphics memory.'],
        ['Rendering', 'Lumen lighting, Virtual Shadow Maps, volumetric fog and Temporal Super Resolution upscaling.'],
        ['Performance tool', 'A built-in benchmark that compares settings from fixed camera positions.']
      ],
      trade: [
        'It is a playable work in progress, not a packaged release.',
        'The 60 FPS result covers standing benchmark views. Running and chases have not been measured yet.'
      ],
      next: 'Measure performance while running and during chases, then package a standalone build.',
      flow: ['Python pipeline', 'Map, models, textures, sounds, NavMesh', 'Unreal Engine 5.8', 'C++ gameplay', 'Scripted checks and benchmark'],
      data: 'One command runs the Python tools that generate the level. C++ handles the player, reading, puzzles and enemy, and a built-in benchmark compares graphics settings from fixed cameras.',
      // Gallery slots. Add a file with the matching name to assets/library/ and it appears; no code changes needed.
      // Videos are .mp4. Images can be .jpg or .png, so leave the extension off here.
      media: [
        { id: 'lh-trailer', type: 'video', src: 'assets/library/trailer.mp4', title: 'Gameplay trailer', subtitle: 'LibraryHorror in 60 to 90 seconds', caption: 'Gameplay from LibraryHorror, a work in progress in Unreal Engine 5.8.' },
        { id: 'lh-puzzles', type: 'video', src: 'assets/library/puzzles.mp4', title: 'Clue books and puzzles', subtitle: 'Candles, paintings and seals', caption: 'Reading the case files and using their clues on the candle, painting and seal puzzles.' },
        { id: 'lh-archivist', type: 'video', src: 'assets/library/archivist.mp4', title: 'The Archivist', subtitle: 'Patrol, investigate, chase and hiding', caption: 'The enemy hunts by sight and sound. Hiding fails if it sees you do it.' },
        { id: 'lh-cover', type: 'image', src: 'assets/library/cover', title: 'LibraryHorror', subtitle: 'Cover image', caption: 'LibraryHorror, a first-person horror game in Unreal Engine 5.8.' },
        { id: 'lh-rotunda', type: 'image', src: 'assets/library/rotunda', title: 'Rotunda', subtitle: 'World', caption: 'The rotunda at the centre of the library.' },
        { id: 'lh-vespers', type: 'image', src: 'assets/library/hall-of-vespers', title: 'Hall of Vespers', subtitle: 'World', caption: 'The Hall of Vespers wing.' },
        { id: 'lh-maps', type: 'image', src: 'assets/library/map-gallery', title: 'Map Gallery', subtitle: 'World', caption: 'The Map Gallery wing.' },
        { id: 'lh-stacks', type: 'image', src: 'assets/library/index-stacks', title: 'Index Stacks', subtitle: 'World', caption: 'The Index Stacks wing.' },
        { id: 'lh-case-files', type: 'image', src: 'assets/library/case-files', title: 'Case files', subtitle: 'Reading', caption: 'One of the six readable case files.' },
        { id: 'lh-detective', type: 'image', src: 'assets/library/detective', title: 'The detective', subtitle: 'Player', caption: 'The player character: trench coat, gloves, fedora and torch.' }
      ]
    },
    {
      id: 'surf-report',
      name: 'Real-Time Surf Report and Marine Forecast',
      short: 'Surf forecast web app covering 114 surf breaks, with a live 3D breaking-wave simulation driven by each spot\'s forecast.',
      stack: ['JavaScript (ES6+)', 'Three.js', 'GLSL', 'Open-Meteo Marine and Weather APIs', 'NOAA CO-OPS Tides and Currents', 'HTML5 Canvas', 'localStorage TTL cache'],
      repo: 'https://github.com/FosterBright18/surf-report',
      demo: 'https://fosterbright18.github.io/surf-report/',
      bullets: [
        'Added a real-time 3D breaking-wave simulation in Three.js and GLSL. Forecast height and period plus seabed slope set the Iribarren number (spilling, plunging or surging), and wind and tide change how hollow the wave breaks.',
        'Parallel fetching (Promise.all) of swell, wind, and NOAA tide predictions behind a 20-minute localStorage cache across 114 surf breaks.',
        'Four wave views (first person at 5\'7" surfer scale, pocket, side and orbit) and six live controls that start from the forecast.',
        'Wave energy (kJ proportional to H squared times T), swell/wind alignment ratings, and a wetsuit advisor.',
        'A transparent heuristic crowd estimator and custom Canvas tide and 7-day charts.'
      ],
      sim: {
        how: [
          'It went through a basic 3D ocean, a painted 2D wave, still images and a full-screen shader before the current version.',
          'The version that worked is one 3D mesh: a wave cross-section repeated down the line, so each slice sits at a later stage of breaking.',
          'The lip pitches, falls and then collapses in separate stages. That keeps the barrel hollow instead of filling it with foam.',
          'The surfboard is seated on sampled points of the moving surface and holds the pocket while the wave breaks behind it.'
        ],
        physics: [
          'Deep-water wavelength: L0 = g T^2 / 2 pi',
          'Iribarren number: slope / sqrt(H / L0). Below 0.4 spills, above 2.0 surges, and between them it plunges.',
          'Offshore wind and low tide make it hollower. Onshore wind crumbles it.',
          'Seabed slope is estimated from each spot\'s bottom type.',
          'A GLSL shader adds ripples, foam and light through thin water.'
        ]
      },
      media: [
        { id: 'surf-pocket', type: 'image', ready: true, src: 'assets/surf/wave-pocket.jpg', title: 'Pocket view', subtitle: '3D wave simulation', caption: 'Captured from the surf report\'s wave simulation: 8 ft at 14 s, 12 knots offshore, steep seabed, low tide. Iribarren number 1.23, plunging.' },
        { id: 'surf-first-person', type: 'image', ready: true, src: 'assets/surf/wave-first-person.jpg', title: 'First person', subtitle: '5\'7" surfer scale', caption: 'The same wave from the board, crouched inside the barrel and looking toward the exit.' },
        { id: 'surf-controls', type: 'image', ready: true, src: 'assets/surf/wave-controls.jpg', title: 'Side view and controls', subtitle: 'Six live controls', caption: 'The simulation inside the app, with controls for height, period, seabed slope, wind, tide and chop.' }
      ],
      trade: [
        'The wave is a shape model driven by coastal-engineering formulas, not a full fluid simulation, so it runs live in a browser.',
        'The crowd estimator is a heuristic, not a headcount.',
        'A 20-minute cache trades freshness for fewer requests.'
      ],
      credits: [
        'The 3D wave simulation was made with AI-assisted development, using Claude Code.',
        'Forecast data comes from Open-Meteo and NOAA CO-OPS.'
      ],
      next: 'Include every possible surf location.',
      flow: ['Open-Meteo', 'NOAA CO-OPS', 'Promise.all', 'TTL cache (20 min)', 'Analytics', 'Canvas charts and 3D wave'],
      challenges: [
        ['Hollow barrel', 'The lip first filled the tube with solid white foam as it landed. Splitting the throw and the collapse into separate stages keeps the tube open.'],
        ['Request volume', 'Three sources load concurrently, and a 20-minute cache avoids refetching.'],
        ['Data to judgment', 'Energy scales with H squared times T, so period matters as much as height. Alignment compares swell and wind to the spot orientation.'],
        ['Honest estimates', 'The crowd estimator is a heuristic with visible inputs, not a headcount.']
      ],
      data: 'Check cache, otherwise fetch in parallel, normalize the hourly series, run analytics, render ratings and charts, then write results back with a timestamp. The wave view reads the same analysis.'
    },
    {
      id: 'frogify',
      name: 'Frogify',
      short: 'A 3D lilypad rhythm game: four frogs hop to charts generated from any song you drop in.',
      stack: ['TypeScript', 'Three.js', 'GLSL', 'Web Audio API', 'Vite', 'Vitest', 'Express'],
      repo: 'https://github.com/FosterBright18/frogify',
      demo: 'https://fosterbright18.github.io/frogify/',
      song: { title: 'Lilypad Bounce', audio: 'songs/lilypad-bounce.wav', chart: 'songs/lilypad-bounce.beatmap.json' },
      bullets: [
        'Builds Easy, Normal, and Hard charts from a song in one FFT pass, using spectral flux over four frequency bands, adaptive thresholds, tempo estimation, and beat-grid quantization.',
        'Three.js pond with custom GLSL water, instanced lilypad notes, and a Canvas 2D fallback if WebGL2 is unavailable or lost.',
        'Tap and hold notes judged to a PERFECT window of +/-38 ms, five built-in songs, and eight unlockable frogs saved in localStorage.'
      ],
      trade: [
        'YouTube import needs the local Express server, so the hosted demo plays the built-in songs and your own audio files.',
        'Estimated tempo is folded into 80 to 176 BPM, so very slow or very fast songs can chart at double or half time.'
      ],
      next: 'Add an online leaderboard.',
      flow: ['Song file', 'Decode', 'FFT, 4 bands', 'Spectral flux onsets', 'Beat-grid chart', 'Three.js pond'],
      challenges: [
        ['Drift', 'Song position always comes from AudioContext.currentTime, the audio hardware clock, never a frame counter.'],
        ['False onsets', 'My earlier generator used overlapping bands that overwrote each other\'s history. Frogify uses separate bands and updates each magnitude once per FFT frame.'],
        ['Frame rate', 'Lilypads, logs, and droplets are drawn from instanced pools, and pixel ratio is capped by quality preset.']
      ],
      data: 'Audio is decoded and split into FFT frames. Rising energy in each band becomes a note in one of four lanes (D, F, J, K), and long sustained notes become holds. Play compares key times to note times, then saves scores and unlocks locally.'
    }
  ],
  unomiVerify: 'Sponsor repository (UNOMi-Solutions/Unreal_Engine_Plugin), details on request',
  how: [
    'Source control and code review workflow with Git and GitHub.',
    'Task and milestone tracking in Taiga.',
    'Day-to-day technical communication on Discord and Zoom.',
    'Collaborating with ASU Capstone Team 2 and Pixel Pirate Studio sponsor engineers across Unreal Engine 5.8, Blender, Maya, and Cinema 4D pipelines.'
  ],
  support: 'CSE 330 (Operating Systems), CSE 445 (Distributed Software Development), and CSE 464 (Software Quality Assurance & Testing) directly support the distributed client-server architecture, async networking, and verification work across UNOMi and these projects.',
  timeline: [
    ['Sept 2026 to Present', 'UNOMi Software Update (Emotion Engine), Pixel Pirate Studio — Software Engineering Intern and ASU Senior Capstone (CSE 485)'],
    ['Expected 2027', 'B.S. Computer Science (Software Engineering), Arizona State University'],
    ['Dec 2026', 'LibraryHorror (work in progress)'],
    ['Fall 2026', 'Real-Time Surf Report, Frogify']
  ],
  refs: [],
  skills: {
    'Languages': ['C++', 'C#', 'Python', 'JavaScript (ES6+)', 'SQL', 'HTML5', 'CSS3'],
    'Engines, Graphics and Tools': ['Unreal Engine 5.8 (Slate UI, IAnimationDataController, Morph Targets, Material UVs)', 'Blender API', 'Maya', 'HTML5 Canvas', 'Web Audio API', 'Git/GitHub', 'Visual Studio 2022', 'VS Code'],
    'Backend, Testing and Architecture': ['Node.js', 'Express', 'WebSockets', 'PostgreSQL', 'REST APIs', 'FastAPI / Cloud Run Integration', 'C# WCF & ASP.NET', 'JUnit', 'Basis-Path & Control-Flow Graph Testing'],
    'Game Development': ['Game Design', 'Art Direction', 'Playtesting', 'Bug Reporting', 'AI-Assisted Development', 'UMG', 'AI Perception', 'NavMesh', 'Performance Profiling']
  },
  courses: [
    'CSE 485 — Computer Science Capstone I',
    'CSE 445 — Distributed Software Development',
    'CSE 460 — Software Analysis and Design',
    'CSE 464 — Software Quality Assurance and Testing',
    'CSE 330 — Operating Systems',
    'CSE 340 — Principles of Programming Languages',
    'CSE 355 — Theoretical Computer Science',
    'CSE 365 — Information Assurance',
    'MAT 343 — Applied Linear Algebra',
    'IEE 380 — Probability and Statistics for Engineering'
  ]
};
