# Parking Counter: no more missing receipts, no more overcharging

**Live demo:** https://parkingcounter.vercel.app · **Built for:** Hack Days in Faisalabad X Himmatkaar (MLH) · **Prize track:** Best Use of the Google Gemini API

## The problem

At most parking lots in Pakistan (offices, markets, hospitals, plazas) the system runs on paper slips and trust:

- Attendants often don't give a receipt, so there is no record of the car.
- Drivers get overcharged, and without a slip they can't prove what they should have paid.
- Owners lose revenue: cash collected without a receipt never reaches the books.
- Running one lot takes 3 to 4 people to count cars, write slips and collect money.

## Our solution

Parking Counter turns any camera (a phone or a laptop webcam) into an automatic parking desk:

1. **Entry:** every vehicle is detected, its number plate is read and a ticket opens automatically.
2. **Exit:** the same plate closes the ticket, and a receipt shows the exact time parked and the correct charge. You can print it (80 mm receipt printers work) or **save it as a PDF**.
3. **Owner:** a live dashboard shows every entry and exit, totals by vehicle type and history, with CSV export. A Gemini analyst answers questions such as *"How many cars parked today?"*

- **No excuses:** every car has a digital record.
- **No overcharging:** the fee comes from the actual time parked, not from the attendant.
- **No lost revenue:** the owner sees exactly how many cars came and what should have been collected.
- **Lower staff costs:** one guard with a phone can do the counting and slip work.

## Try it in 1 minute

1. Open https://parkingcounter.vercel.app/app (Chrome or Edge).
2. Click **Start camera**, or open a **Video file** or paste a **Video link**.
3. Click **Draw line** and click two points across the gate.
4. Turn on **Read number plates**. Cars crossing toward IN get a ticket, and cars crossing toward OUT get a receipt.
5. Try **Auto-setup with AI**, **Ask** and **Report** (Gemini).

## Why Gemini is at the core

Fast, repetitive work (detecting and tracking vehicles every frame) runs on the device. Work that needs understanding goes to **Gemini**, which returns structured JSON (response schemas), so its answers drive the app directly:

| Feature | What Gemini does |
|---|---|
| **Scan plate with Gemini** | Reads every plate in the frame and returns plate text, vehicle type and confidence. It handles hard plates (non-standard fonts, stickers, blur) that the on-device reader misses. A new plate opens a ticket; a plate that is already inside is checked out with a receipt. |
| **Auto-setup with AI** | Looks at one camera frame and places the counting line (IN facing the entry) and zone, and picks the camera view and what to count. A new camera is set up in one click. |
| **AI analyst: Ask and Report** | Answers questions in plain English from the live or dashboard data, and writes a one-click manager report. |

Reliability: the server tries a chain of Gemini models with timeouts and cooldowns, so one busy or out-of-quota model doesn't stop the AI features. The API key is a server-only environment variable on Vercel: it never reaches the browser and is not in the code.

## Quality checks (SQA)

Tested on the live site with Playwright using real public data:

- **Counting:** Intel's public car-park video, 4 cars. The app counted 2 in and 2 out, which is exact. A zone test counted 2 of 2 cars and ignored the people.
- **Plates, tickets and receipts:** 26 real car photos with known plates from the OpenALPR benchmark, driven through the gate. 17 of 20 plates were read exactly and all 20 within one character. All 12 exits got the right receipt, and cars that never entered were flagged "no entry".
- **Moving cars (3× speed with motion blur):** 8 of 10 plates were usable, and all 10 cars were counted.
- **Security:** the video-link proxy blocks localhost, private IPs, cloud-metadata addresses, `file://` and non-video pages.
- **Mobile and accessibility:** no sideways scrolling at 390 px, and every button and image has a label.

## Privacy

Video never leaves the device: detection, tracking and on-device plate reading all run in the browser. Only when you press a Gemini button is a single still frame (or just the counts, for the analyst) sent to Gemini.

## Tech stack

| Layer | Technology |
|---|---|
| Framework | **Next.js 16** (App Router, TypeScript), deployed on **Vercel** |
| Computer vision | **OpenCV.js** for image prep (`cvtColor`, `resize`, `copyMakeBorder` letterbox, `blobFromImage`) and the zone test (`pointPolygonTest`) |
| Object detection | **YOLO11n** (ONNX) on **ONNX Runtime Web**: **WebGPU** on the GPU, with a WebAssembly fallback on the CPU |
| Tracking & counting | TypeScript IoU + distance tracker, line crossing (IN/OUT) and zone occupancy |
| AI analyst | **Google Gemini API** (`@google/genai`) in Next.js route handlers: vision auto-setup, chat and reports |

## Gemini AI features

YOLO11 does the fast per-frame detection in the browser. **Google Gemini** adds understanding on top, and is only called when you press a button or ask a question, so live counting stays fast.

| Feature | Where | What it does |
|---|---|---|
| **Auto-setup with Gemini** | Live counter → Counting | Sends one frame to Gemini's vision model. It describes the scene and picks what to count, the camera view (street / overhead) and the count point. It also draws the counting line, with IN facing the way vehicles enter, and the zone. You can give it a goal, e.g. *"count cars entering the car park"*. |
| **Gemini analyst: Ask** | Live counter and Dashboard | Ask in plain language: *"When are the peak hours?"*, *"Is the car park filling up?"*, *"What should I change at rush hour?"*. Answers come from your real counts (live session or the dashboard's range) with personalized advice. |
| **Gemini analyst: Report** | Live counter and Dashboard | One click writes a manager-ready report: key numbers, busiest periods, insights and recommendations. Download as Markdown or copy it. |
| **Scan plate with Gemini** | Live counter → Parking tickets | Gemini reads every number plate in the current frame (and names the car). One click opens a parking ticket, or, if that car is already inside, checks it out, calculates the fee and shows the printable receipt. Works alongside the on-device plate reader and catches plates it misses. |

Privacy: the analyst sends only aggregate counts, never video. Auto-setup and the plate scan send only the one frame you ask Gemini to look at. The API key stays on the server (`src/lib/gemini.ts`, `src/app/api/ai/*`).

## How it works

```
camera / video ─► OpenCV.js ─► YOLO11 (ONNX Runtime Web) ─► NMS ─► tracker ─► line + zone counts
                  letterbox     WebGPU or WebAssembly                  IDs       dashboard
```

1. Each video frame is drawn to a canvas, shrunk to 640 px and read by OpenCV.js.
2. OpenCV.js letterboxes it to 640×640 and builds the model input with `cv.blobFromImage`.
3. ONNX Runtime Web runs YOLO11 and returns 8,400 candidate boxes. Boxes below the confidence threshold and duplicates are removed (NMS).
4. The tracker gives each object a stable ID. An object is counted once when its path crosses the line. `cv.pointPolygonTest` checks whether it is inside the zone.
   - **Two-stage matching (the ByteTrack idea):** detections down to 20% confidence can keep an existing track alive, but only those of 40% or more start a new one. Dark or partly hidden vehicles therefore keep their ID instead of flickering into "new" vehicles.
   - **Class switches:** car, bus and truck may swap on the same vehicle without breaking its track. The label shown is the one the vehicle was seen as most often.
   - **Parked vehicles:** a track that isn't moving is remembered 5× longer.
   - **In the zone:** a vehicle is in the zone when its counting point is inside **or** at least 40% of its box overlaps the zone, so a car half inside counts. A vehicle missed for 1–2 frames stays counted.
   - **Zone visitors:** a vehicle counts as a zone visitor after 3 frames in a row inside.
   - **Duplicate boxes:** duplicate removal (NMS) runs across look-alike classes (car/bus/truck, bicycle/motorcycle), so the model's habit of returning one vehicle as both "car" and "truck" no longer makes it two vehicles.
   - **By type:** the card shows crossings per type when a line is drawn, or unique vehicles per type that visited the zone when only a zone is drawn.
5. The canvas draws boxes, trails, the line and the zone every screen refresh, and the dashboard updates live.
   - **Boxes line up with the picture:** the stage shows the exact frame that was analysed, not the live video, because the live video runs about 100 ms ahead of the detections. Each frame is grabbed from the video once, and the small analysis copy is made from that grab. Edge can advance the video between two `drawImage` calls; we measured it, and it left boxes trailing moving cars.
   - **Live numbers with nothing drawn:** the tiles show vehicles in view now, unique vehicles seen and the most common type. Inbound/Outbound appear when you draw a line; In zone and Visited appear when you draw a zone.

Measured in Microsoft Edge on a laptop with Intel integrated graphics: the detector is ready in about 9 s on the first visit, then runs at **about 11–12 FPS on WebGPU**. The CPU fallback is about 360 ms per frame.

### Sources: camera, video file or video link

- **Camera:** any webcam or phone camera.
- **Video file…:** a recording from your device. It never leaves the browser.
- **Video link:** paste a direct link to an `.mp4` or `.webm` file from anywhere on the web.
  - Browsers don't let a page read pixels from another site's video, so the link is streamed through the app's own `/api/video` route.
  - That route only fetches public `http(s)` addresses. It refuses localhost and private-network addresses (checked on every redirect) and refuses anything that isn't a video, up to 500 MB.
  - Web pages and YouTube links can't work. The app explains this when you paste one.
  - On Vercel, the video's bytes pass through a serverless function, so long videos use function time.

### Camera view: street level or overhead

The YOLO11 model learned what cars look like from the side and at an angle. **Seen from directly above (drone, ceiling or high-pole cameras), it labels cars as "cell phone"**: measured at 76–92% confidence on a top-down parking clip, where "car" scored about 0.

Set **Camera view → Overhead** for these cameras. The counter then reads those look-alikes ("cell phone", "suitcase") as cars and merges overlapping duplicates. On the Intel sample [car-detection.mp4](https://github.com/intel-iot-devkit/sample-videos) it counts all 4 cars in the correct directions; in street mode it finds 0. Keep **Street level** for normal cameras, so real phones are never counted.

### Number plates and parking tickets

Switch on **Read number plates** in the *Parking tickets* panel and draw a line across the gate. **IN** is entry and **OUT** is exit.

1. **Read the plate:** when a vehicle is at least 150 px wide, the app crops it from the full-resolution frame. A plate detector (YOLOv9-tiny, 384 px, duplicate removal built in) finds the plate. OpenCV.js crops it and resizes it to 128×64, and a plate-reading model reads up to 10 characters (0–9, A–Z).
2. **Vote on it:** each vehicle is read every few frames, and only reads with at least 80% confidence count. Moving vehicles are read before parked ones. The plate settles once 3 reads agree, and later, closer reads can still overturn an early misread.
3. **Open the ticket:** crossing toward **IN** opens a ticket with the plate, entry time and a small photo of the plate. If the plate isn't settled yet, the ticket waits briefly for it, and is never lost when the video stops or changes.
4. **Close it and print:** crossing toward **OUT** finds the open ticket for that plate, allowing one misread character. It works out the fee and opens an **80 mm receipt**: **Print** sends only the slip to any printer, receipt printers included.
5. **Pricing:** price per started hour after a number of free minutes, never below a minimum fee. All of it is editable, along with the car park name, currency and auto-print.
6. **Staff controls:** fix a misread plate by clicking it, **Check out** a car by hand, add a car by plate, and reprint or delete receipts.

Both plate models run on the CPU (WebAssembly), so they don't slow down the vehicle detector on the GPU. They download only when plate reading is switched on (12 MB in total).

Tickets are saved in this browser, like the counting history, so this setup is for **one computer at one gate**. Separate entry and exit gates would need a shared database.

**Tested on the garage clip:**
- **Mercedes:** read as CB9551MX in 3 of 3 runs, matched at the exit, receipt printed.
- **Audi:** read as E8899MT exactly in 1 of 3 runs, and one character off (E8099MT) in 2. That still matches at the exit, and the plate photo shows staff the true plate.

**Accuracy depends most on the camera.** Plates need to be sharp and roughly 100+ px wide, so use a camera close to the gate, not a wide overview. The reading model was trained on plates from 60+ countries in Latin letters and digits. Pakistan isn't on its list, so test it on local plates.

### Detection model: Fast or Accurate

| | Fast · YOLO11n | Accurate · YOLO11s |
|---|---|---|
| Download | 10 MB | 36 MB |
| Speed (Edge, laptop iGPU, WebGPU) | ~8–9 FPS | ~5 FPS |
| Lorry, 27 sampled frames: right type / wrong type | 5 / 2 | 23 / 0 |
| Cyclists, 21 frames | 11 / 0 | 17 / 0 |
| Hanoi motorbikes, in the app | 49 motorcycles, 25 cars, 5 bicycles | 58 motorcycles, 15 cars, 1 bicycle |

Fast is the default. Pick **Accurate** when vehicle *types* matter (bus vs truck, bicycle vs motorcycle). The second model is only downloaded when chosen.

### Tested on 14 clips

The clips, their direct links, licences and the true answers are listed in [docs/TEST_VIDEOS.md](docs/TEST_VIDEOS.md).

- **Zone counting:** 4 of 5 clips are exact (max in zone and unique visitors). The miss is a portrait phone clip of tiny, dark parked cars, where about half are found.
- **Types:**
  - Recognised correctly: buses (including London double-deckers), trucks, motorcycles and bicycles.
  - A rear view of one lorry is called a bus by Fast; it is found as a truck by Accurate.

Known limits:
- A bus filling the whole frame right next to the camera can be split into several IDs, so it is counted more than once.
- Silhouettes in the dark aren't detected.
- With a moving camera, unique counts are rough.

## Project structure

```
src/
├── app/
│   ├── page.tsx                 landing page (/)
│   ├── app/page.tsx             live counter (/app)
│   ├── layout.tsx, globals.css  fonts, design tokens
├── components/
│   ├── landing/                 DeviceMockups (hero dashboard), landing styles
│   └── counter/                 CounterApp, VideoStage (canvas), Dashboard, useCounterEngine
└── lib/vision/
    ├── runtime.ts               loads OpenCV.js and ONNX Runtime Web on demand
    ├── detector.ts              OpenCV.js pre-processing + YOLO11 inference + NMS
    ├── tracker.ts               tracker, line counter, zone counter
    └── types.ts
public/models/yolo11n.onnx       detector model (10.7 MB)
scripts/copy-vendor.mjs          copies OpenCV.js + ONNX Runtime into public/vendor before dev/build
```

`public/vendor/` is generated by `scripts/copy-vendor.mjs` and is not committed.

## Scroll-driven video hero (optional)

The landing page can open with a full-screen video that plays as you scroll, with YOLO11 detection boxes drawn on the vehicles and text chapters that fade in and out. This is the same technique Apple uses for its product pages.

1. Use footage **you own or have a licence for**. It will be published on your site. A 5–15 second clip of a road, car park or garage works well, in landscape or portrait.
2. Generate the frame sequence. OpenCV extracts the frames and runs YOLO11 on each one:
   ```bash
   pip install opencv-python numpy
   python tools/make_scroll_sequence.py path/to/video.mp4            # 120 frames by default
   python tools/make_scroll_sequence.py clip.mp4 --frames 160 --quality 70
   # what this site uses: 4K source, cleaned up, plus a portrait set for phones
   python tools/make_scroll_sequence.py clip.mp4 --last 10 --frames 150 --max-side 1920 --quality 82 --enhance --mobile 1280
   ```
   This writes `public/scroll/frame_000.webp …` plus `public/scroll/manifest.json` (about 5–15 MB).
   - **`--enhance`:** cleans up dark footage in four steps: denoise first, then CLAHE contrast, a gamma lift for the shadows, and an unsharp mask.
   - **`--mobile 1280`:** adds a 720×1280 portrait set in `public/scroll/m/`, cut from the full-resolution source. Phones and portrait tablets load it: 6.7 MB instead of 16 MB, and sharper.

   **How the page plays it:**
   - **Load order:** frames load coarse to fine (every 16th first), and each is decoded off the main thread.
   - **Drawing:** happens only on scroll or resize, on a canvas no larger than the frames.
   - **Frosted glass:** cards over the video only use it on desktop.
   - **Result:** in testing, a steady 60 FPS while scrolling, from a 320 px phone to a 2560 px monitor.
3. Commit `public/scroll/` and deploy. The page detects the sequence at build time and shows the scroll story as the hero. The tablet dashboard then follows it as the next section. Delete the folder to go back to the tablet hero.

Portrait (phone) videos are shown whole over a blurred copy of themselves on wide screens, and full-bleed on phones.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000. Camera access works on `localhost` and on any `https://` site.

For the Gemini features, get a free key at https://aistudio.google.com/apikey and put it in a file named `.env.local` in this folder:

```
GEMINI_API_KEY=your_key_here
```

`.env.local` is ignored by git. Optional: `GEMINI_MODEL` (default `gemini-3.8-flash`) and `GEMINI_FALLBACK_MODEL` (default `gemini-3.6-flash`, used if the main model is overloaded).

## Deploy to Vercel

**Option A: GitHub (recommended)**
1. Push this folder to a GitHub repository.
2. On vercel.com, click **Add New → Project** and import the repository. The framework is detected as **Next.js**, so no settings need changing.
3. In **Settings → Environment Variables**, add `GEMINI_API_KEY` with your key (Production, Preview and Development).
4. Click **Deploy**. Your site will be live at `https://<project>.vercel.app`. If you add the key after deploying, redeploy once so it takes effect.

**Option B: Vercel CLI**
```bash
npm i -g vercel
vercel          # preview deployment
vercel --prod   # production
```

`next.config.ts` sets `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers. These let ONNX Runtime use multi-threaded WebAssembly on devices without WebGPU, and Vercel applies them automatically.

## Notes and limitations

- Speed depends on the visitor's device. Browsers with WebGPU (recent Chrome and Edge) are much faster than the CPU fallback.
- The first visit downloads about 55 MB (OpenCV.js 13 MB, ONNX Runtime 29 MB, model 11 MB). After that, the browser caches everything.
- An object hidden behind another while it crosses the line can be missed. An object that leaves the frame and returns gets a new ID.
- Recorded videos must use a codec the browser can play, such as H.264 MP4 or WebM.

## Credits

Scroll-story footage: [Parking lot](https://www.pexels.com/video/parking-lot-18320892/) by Oleh Budurov on Pexels (free to use under the Pexels license), last 10 seconds.

Number-plate models, both under the MIT licence:
- `public/models/plate-detector.onnx` is `yolo-v9-t-384-license-plates-end2end` from [open-image-models](https://github.com/ankandrew/open-image-models).
- `public/models/plate-ocr.onnx` is `cct_s_v2_global` from [fast-plate-ocr](https://github.com/ankandrew/fast-plate-ocr).

