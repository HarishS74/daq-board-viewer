<<<<<<< HEAD
# 20Kg_DAQ_V1 Rev 1.4 — 3D Interactive Presentation & PCB Tracer

An interactive, high-performance 3D WebGL digital twin and reverse-engineering suite for the **20Kg_DAQ_V1 Rev 1.4** 4-layer industrial Data Acquisition (DAQ) board, built for **REUDE Technologies**.

Developed using **Three.js**, **Vite**, and **Draco geometry compression**, the application runs smoothly on desktop and mobile browsers, combining exploded assembly animations, interactive schematic click-to-locate inspection, and an extensible PCB tracing engine.

---

## Key Features

- **3D Exploded & Assembled Views**: Smooth animated physical detachment and reassembly of all 253 hardware components and structural board layers.
- **Interactive Schematic & Component Directory**: Click-to-locate navigation between 2D circuit schematics and 3D board geometry. Highlights critical ICs (STM32 Cortex-M4 MCU, W5500 Ethernet, HX711 24-bit ADC, LM76003 Buck Regulator, connectors, and analog conditioning stages) with pulsing locator beacons and camera glide transitions.
- **Reverse-Engineering PCB Tracer**:
  - **4-Action Minimalist UI**: Upload board reference photos, Draw traces with pen, Erase, and Export.
  - **Offscreen Canvas Architecture**: Independent drawing canvases clamped to $\le 2048\text{ px}$ with stroke-only texture updates.
  - **Layer Alignment**: Sub-pixel nudge controls ($X/Y$), scale ($0.1\%$ steps), rotation ($0.1^\circ$ steps), horizontal mirror flipping, and high-contrast grayscale toggles.
  - **Netlist Manager**: Color-coded electrical nets (GND, 3V3, SPI, Signals) with show/hide eye toggles.
  - **Session Persistence**: Export/import sessions as JSON, download transparent layer PNGs, and automatic `localStorage` autosave.
- **Performance Optimized**:
  - **90% Smaller 3D Model**: Geometry compressed with Draco (`KHR_draco_mesh_compression`) from 26.8 MB down to **2.69 MB**.
  - **Render on Demand**: 0 FPS when idle (0% CPU/GPU battery drain), locked 60 FPS during camera motion, animation, and stroke painting.
  - **Clamped Pixel Ratio**: Device Pixel Ratio strictly capped at 1.5× to eliminate high-DPI GPU fillrate bottlenecks.
  - **Fast Offline Decoding**: Local WebAssembly Draco decoders served directly from `/draco/`.

---

## Project Structure

```text
daq-board-3d/
├── public/
│   ├── DAQ_board.glb           # Draco-compressed 3D DAQ board model (2.69 MB)
│   ├── draco/                  # Local Draco WebAssembly decoders (.js & .wasm)
│   ├── logo.png                # REUDE Technologies brand logo
│   ├── reference_trace.jpg     # Default reference photo for PCB tracing
│   └── schematic.jpg           # PCB schematic and routing diagram
├── src/
│   ├── components/             # Reusable viewer modules
│   ├── styles/
│   │   └── style.css           # Clean Light Studio design system & responsive rules
│   ├── trace/
│   │   ├── DrawingEngine.js    # 3D raycast-to-UV interpolated stroke engine
│   │   ├── LayerManager.js     # Offscreen canvases & Three.js plane meshes
│   │   ├── NetManager.js       # Electrical netlist and color management
│   │   ├── TraceMode.js        # Main tracer orchestrator & lifecycle manager
│   │   └── TracePanel.js       # Docked floating card UI & action buttons
│   ├── componentSpecs.js       # Component specifications & metadata
│   ├── main.js                 # Three.js scene, lighting, controls, and render loop
│   └── projectInfo.js          # Board technical specifications
├── index.html                  # HTML entry point with clean Light theme chrome
├── package.json                # Project dependencies and npm scripts
├── vite.config.js              # Vite bundler configuration
└── .gitignore                  # Excludes node_modules, dist, and local caches
```

---

## Getting Started

### Prerequisites

- **Node.js**: `v18.0.0` or higher (Node 20+ LTS recommended)
- **Package Manager**: `npm`, `pnpm`, or `yarn`

### Installation

1. Clone or download the repository:
   ```bash
   git clone <repository-url>
   cd daq-board-3d
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Launch the development server:
   ```bash
   npm run dev
   ```

4. Open your browser and navigate to the local URL (typically `http://localhost:5173/`).

---

## Production Build

To compile and bundle the application for production:

```bash
npm run build
```

This creates an optimized, minified production build in the `dist/` directory:
- Tree-shaken JavaScript bundles (`dist/assets/*.js`)
- Minified CSS stylesheet (`dist/assets/*.css`)
- Static assets copied directly from `public/` (`/DAQ_board.glb`, `/draco/`, images)

To preview the production build locally before deployment:
```bash
npm run preview
```

---

## Deployment Guide

All assets (3D models, textures, images, and Draco wasm binaries) are referenced using root-relative paths (`/DAQ_board.glb`, `/logo.png`, `/schematic.jpg`, `/draco/`). This ensures zero-configuration deployment across any static hosting platform.

### Deploy to Vercel

1. Push your repository to GitHub / GitLab / Bitbucket.
2. Import the project into [Vercel](https://vercel.com).
3. Vercel automatically detects **Vite**:
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
4. Click **Deploy**.

Alternatively, deploy directly from the CLI:
```bash
npx vercel
```

### Deploy to Netlify

1. Connect your repository to [Netlify](https://www.netlify.com).
2. Configure build settings:
   - **Base directory**: `daq-board-3d` (or leave empty if repo root)
   - **Build command**: `npm run build`
   - **Publish directory**: `dist`
3. Click **Deploy Site**.

Alternatively, deploy via Netlify CLI:
```bash
npx netlify deploy --prod --dir=dist
```

### Deploy to GitHub Pages

1. In `vite.config.js`, set `base`:
   ```javascript
   export default {
     base: './', // or '/<repository-name>/'
   };
   ```
2. Build and publish `dist/` to the `gh-pages` branch.

### Deploy to Nginx / Docker / Apache

Copy the contents of the `dist/` directory to your web server root (e.g., `/usr/share/nginx/html`).

Ensure the web server serves standard MIME types:
- `.glb` → `model/gltf-binary`
- `.wasm` → `application/wasm`
- `.json` → `application/json`

Example Nginx block:
```nginx
server {
    listen 80;
    server_name example.com;
    root /usr/share/nginx/html;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    types {
        model/gltf-binary glb;
        application/wasm  wasm;
    }
}
```

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Toggle Exploded View / Assembled View |
| `P` | Select Pen Tool (Draw traces) |
| `E` | Select Eraser Tool |
| `[` / `]` | Decrease / Increase brush stroke width |
| `1` / `2` / `3` | Switch Face: `1` Top, `2` Bottom, `3` Both |
| `Ctrl + Z` | Undo last stroke |
| `Ctrl + Y` | Redo stroke |

---

## Technical Specifications (Board Reference)

- **Model**: `20Kg_DAQ_V1 Rev 1.4`
- **Board Stack**: 4-Layer TG170 FR4, 1.51 mm thickness
- **Dimensions**: 85.0 mm × 140.0 mm
- **Hardware Count**: 253 mounted SMD & through-hole components
- **Primary MCU**: STM32 Cortex-M4 (168 MHz, LQFP-100)
- **Telemetry**: W5500 10/100 Mbps hardware TCP/IP Ethernet + mid-mount USB-C
- **Analog Conditioning**: 3× HX711 24-bit delta-sigma ADCs with TLV9062 low-noise precision op-amps

---

## License

Proprietary — Developed for **REUDE Technologies**. All rights reserved.
=======
# daq-board-viewer
>>>>>>> 60451adfd431cedcf801ab72b16c5b3e83b09124
