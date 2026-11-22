/**
 * Wires the interactive controls and cinematic film director to the viewer.
 */
export class ControlPanel {
  constructor(root, viewer, shell) {
    this.viewer = viewer;
    this.shell = shell;
    this.slider = root.querySelector('#timeline');
    this.output = root.querySelector('#timeline-value');
    this.playLabel = root.querySelector('[data-role="play-label"]');
    this.playBtn = root.querySelector('[data-action="play"]');
    this.cinematicBtn = root.querySelector('[data-action="cinematic"]');
    this.loop = root.querySelector('#loop');
    this.speedSelect = root.querySelector('#speed-select');
    this.sceneSelector = root.querySelector('#scene-selector');
    this.scrubbing = false;

    const on = (sel, fn) => root.querySelector(`[data-action="${sel}"]`)?.addEventListener('click', fn);
    on('explode', () => viewer.explode());
    on('assemble', () => viewer.assemble());
    on('play', () => viewer.togglePlay());
    on('cinematic', () => {
      if (viewer.cinematicPlaying) {
        viewer.pauseCinematic();
      } else {
        viewer.startCinematic(viewer.currentScene || 1);
      }
    });
    on('reset-camera', () => viewer.resetCamera());

    if (this.loop) {
      this.loop.addEventListener('change', () => viewer.setLoop(this.loop.checked));
    }

    if (this.speedSelect) {
      this.speedSelect.addEventListener('change', () => {
        viewer.speedMultiplier = parseFloat(this.speedSelect.value) || 1.0;
      });
    }

    if (this.sceneSelector) {
      this.sceneSelector.addEventListener('change', () => {
        const sc = parseInt(this.sceneSelector.value, 10);
        if (sc >= 1 && sc <= 8) {
          viewer.jumpToScene(sc);
        }
      });
    }

    // Direct scene navigation buttons
    root.querySelectorAll('[data-jump-scene]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = parseInt(btn.dataset.jumpScene, 10);
        viewer.jumpToScene(sc);
      });
    });

    this.slider.addEventListener('pointerdown', () => (this.scrubbing = true));
    window.addEventListener('pointerup', () => (this.scrubbing = false));
    this.slider.addEventListener('input', () => {
      viewer.setAmount(Number(this.slider.value) / 100);
      this._showValue(Number(this.slider.value));
    });

    // Fullscreen
    const fsBtn = root.querySelector('[data-action="fullscreen"]');
    const req = shell.requestFullscreen || shell.webkitRequestFullscreen;
    if (!req) {
      if (fsBtn) fsBtn.hidden = true;
    } else if (fsBtn) {
      fsBtn.addEventListener('click', () => {
        const cur = document.fullscreenElement || document.webkitFullscreenElement;
        if (cur) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        else req.call(shell);
      });
      const syncFs = () => {
        const on = document.fullscreenElement === shell || document.webkitFullscreenElement === shell;
        fsBtn.textContent = on ? 'Exit Fullscreen' : 'Fullscreen';
      };
      document.addEventListener('fullscreenchange', syncFs);
      document.addEventListener('webkitfullscreenchange', syncFs);
    }
  }

  setEnabled(enabled) {
    this.shell.querySelectorAll('.controls button, .controls input, .controls select').forEach((b) => (b.disabled = !enabled));
  }

  /** Called by the viewer on every animation / cinematic frame update. */
  update({ amount, playing, mode, scene, cinematicTime }) {
    if (!this.scrubbing) {
      this.slider.value = String(Math.round(amount * 1000) / 10);
      this._showValue(amount * 100);
    }

    if (this.playLabel) {
      this.playLabel.textContent = playing ? '❚❚ Pause' : '▶ Play';
    }
    if (this.playBtn) {
      this.playBtn.setAttribute('aria-label', playing ? 'Pause animation' : 'Play animation');
    }

    if (this.cinematicBtn) {
      if (mode === 'cinematic' && playing) {
        this.cinematicBtn.classList.add('btn-active');
        this.cinematicBtn.innerHTML = '<span class="glow-dot"></span> Cinematic Active';
      } else {
        this.cinematicBtn.classList.remove('btn-active');
        this.cinematicBtn.innerHTML = '🎬 Launch Cinematic Film';
      }
    }

    if (this.sceneSelector && scene) {
      this.sceneSelector.value = String(scene);
    }

    // Update scene HUD indicators
    document.querySelectorAll('[data-jump-scene]').forEach((btn) => {
      const s = parseInt(btn.dataset.jumpScene, 10);
      if (s === scene) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    const hudScene = document.getElementById('hud-scene-title');
    if (hudScene && scene) {
      const titles = [
        '',
        'SCENE 1 : HERO INTRO',
        'SCENE 2 : CONTROLLED EXPLODED VIEW',
        'SCENE 3 : PCB REVEAL & MICRO-LIFT',
        'SCENE 4 : ARCHITECTURE SIGNAL FLOW',
        'SCENE 5 : MICRO DETAIL GLIDE',
        'SCENE 6 : FULL EXPLODED BEAUTY SHOT',
        'SCENE 7 : PRECISION REASSEMBLY',
        'SCENE 8 : FINAL HERO PRESENTATION'
      ];
      hudScene.textContent = titles[scene] || '';
    }
  }

  _showValue(v) { this.output.textContent = `${Math.round(v)}%`; }
}
