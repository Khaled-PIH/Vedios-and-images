# Studio: AI video and image maker

A self-hosted web app for:

- **Images like Nano Banana.** Create photoreal or stylized images and **edit** them with words ("make it night", "put this product on a marble table", "same person, now at the beach"). It runs on Google's Nano Banana models (`gemini-2.5-flash-image`, and Nano Banana Pro `gemini-3-pro-image-preview`). You can add up to 14 reference images to merge them or keep a character consistent.
- **Videos that look shot on a camera.** It uses Google **Veo 3.1**, which makes realistic footage with sound. Camera presets include handheld phone (live), vlog/selfie, live news, cinematic dolly, drone, action-cam POV, CCTV, tripod and 3D animation. You can animate a photo (start image), set the last frame (end image), or **continue a shot** from the last frame of a clip to build longer scenes.
- **Story maker.** You give one idea. Gemini writes a storyboard, Nano Banana draws each scene so the characters stay the same, Veo animates the scenes if you want, and the editor cuts a finished story with captions, transitions, title and music.
- **Editor (runs locally on ffmpeg).** You edit stories, reels and animations in 9:16, 16:9, 1:1 or 4:5:
  - Trim, speed (0.25×–4×), reverse, mute or keep the clip's sound
  - Moving stills: zoom in/out (Ken Burns), pans, and a **handheld** shake that makes a still photo look like live footage
  - Fill (crop) or Fit with a blurred background
  - 20+ transitions (fade, slide, wipe, circle, zoom, pixelize…)
  - Animated captions (fade, pop, slide, typewriter). **Arabic and other RTL text are shaped correctly.**
  - Color looks: cinematic, **live camera** (shake + grain), vintage film, VHS, B&W, vivid, warm, cool
  - **● REC** camera overlay or **LIVE** broadcast overlay with a running timecode
  - Opening title, background music with fade-out, MP4 export
- **Library.** Upload your own photos, videos and music, and keep everything you generate in one place.

## Run it

Requirements: Node 18+ and ffmpeg (with libass, which is the default on most Linux distributions and in Homebrew).

```bash
cp .env.example .env        # put GEMINI_API_KEY=... in it (or paste the key in Settings in the app)
npm start                   # open http://localhost:3000
```

There are no npm dependencies to install.

- **API key:** get one for free at <https://aistudio.google.com/apikey>. Veo and Nano Banana Pro need billing turned on for your Google AI project.
- **No key yet?** Run `npm run demo`, or tick "Demo mode" in Settings. The AI steps return placeholder media, and the editor works for real.
- **Docker:** `docker build -t studio . && docker run -p 3000:3000 -e GEMINI_API_KEY=... -v studio-data:/data studio`

## Tips for real-camera results

- Pick the **Photoreal** style or a **camera preset**, then describe the moment the way a camera operator would: subject, action, place, light and lens.
- To turn a photo into footage, choose it as the **Start image** and use the **Handheld phone (live)** camera.
- For longer continuous shots, press **Continue shot** on a video. This uses its last frame as the start image for the next clip, and you join the clips in the Editor with a `cut` transition.
- For a still that looks like it was filmed, use the `handheld` animation with the **live** look and the **REC** overlay in the Editor.

## Project layout

```
server.js         HTTP server, jobs, library (no dependencies)
src/google.js     Gemini API: Nano Banana images, Veo video, story planning
src/presets.js    Photo styles and camera presets added to prompts
src/editor.js     ffmpeg editing engine (timeline → MP4)
src/mock.js       Placeholder generators for demo mode
public/           Web UI (vanilla JS)
test/             Engine tests: npm test
data/             Your media and library (created at runtime, git-ignored)
```

You can change model IDs in `.env` (`IMAGE_MODEL`, `IMAGE_MODEL_PRO`, `VIDEO_MODEL`, `VIDEO_MODEL_FAST`, `TEXT_MODEL`).
