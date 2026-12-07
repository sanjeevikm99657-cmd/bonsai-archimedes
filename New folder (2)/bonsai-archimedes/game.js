(() => {
  "use strict";

  // =========================================================================
  // CONSTANTS & UTILITIES
  // =========================================================================
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;
  const GRAVITY = 520;
  const MAX_DT = 1 / 30;
  const PHYSICS_SUBSTEPS = 4;

  const STATES = {
    MENU: "MENU",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    VICTORY: "VICTORY",
    GAME_OVER: "GAME_OVER",
    FINAL_VICTORY: "FINAL_VICTORY"
  };

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function distSq(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return dx * dx + dy * dy;
  }

  // Oriented box collision with rounded behavior for circle
  function resolveCircleOBB(cx, cy, cr, bx, by, bw, bh, angle) {
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const dx = cx - bx;
    const dy = cy - by;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    const halfW = bw * 0.5;
    const halfH = bh * 0.5;
    const clampedX = clamp(lx, -halfW, halfW);
    const clampedY = clamp(ly, -halfH, halfH);

    let diffX = lx - clampedX;
    let diffY = ly - clampedY;
    const d2 = diffX * diffX + diffY * diffY;

    if (d2 >= cr * cr) {
      return null;
    }

    let lnx = 0;
    let lny = 0;
    let penetration = 0;

    if (d2 > 1e-6) {
      const d = Math.sqrt(d2);
      lnx = diffX / d;
      lny = diffY / d;
      penetration = cr - d;
    } else {
      // Center is inside OBB: push out along nearest edge
      const penX = halfW - Math.abs(lx);
      const penY = halfH - Math.abs(ly);
      if (penX < penY) {
        lnx = lx >= 0 ? 1 : -1;
        lny = 0;
        penetration = penX + cr;
      } else {
        lnx = 0;
        lny = ly >= 0 ? 1 : -1;
        penetration = penY + cr;
      }
    }

    // Rotate normal back to world space
    const wCos = Math.cos(angle);
    const wSin = Math.sin(angle);
    const nx = lnx * wCos - lny * wSin;
    const ny = lnx * wSin + lny * wCos;

    return { nx, ny, penetration };
  }

  // =========================================================================
  // AUDIO ENGINE (Web Audio API - Zero External Dependencies)
  // =========================================================================
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
      this.musicTimer = null;
      this.musicStep = 0;
      this.lastRotateClick = 0;
      this.isPlayingMusic = false;
      // Japanese Yo pentatonic scale frequencies (D4, E4, G4, A4, B4, D5, E5, G5)
      this.scale = [293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25, 783.99];
      this.melodyPattern = [0, 2, 3, 5, 3, 2, 4, 2, 0, 3, 5, 6, 5, 3, 2, 1];
    }

    ensureContext() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setEnabled(val) {
      this.enabled = val;
      if (!val) {
        this.stopMusic();
      } else {
        this.ensureContext();
        this.startMusic();
      }
    }

    startMusic() {
      if (!this.enabled || this.isPlayingMusic) return;
      this.isPlayingMusic = true;
      const tick = () => {
        if (!this.enabled || !this.isPlayingMusic) return;
        const ctx = this.ensureContext();
        if (ctx && ctx.state === "running") {
          const noteIdx = this.melodyPattern[this.musicStep % this.melodyPattern.length];
          const freq = this.scale[noteIdx];
          this._playKotoPluck(freq, 0.032, 1.35);
          if (this.musicStep % 4 === 0) {
            // Soft low drone fifth
            this._playPadTone(146.83, 0.018, 2.4);
          }
          this.musicStep++;
        }
        this.musicTimer = window.setTimeout(tick, 680);
      };
      this.musicTimer = window.setTimeout(tick, 350);
    }

    stopMusic() {
      this.isPlayingMusic = false;
      if (this.musicTimer) {
        clearTimeout(this.musicTimer);
        this.musicTimer = null;
      }
    }

    _playKotoPluck(freq, gainAmt, duration) {
      const ctx = this.ctx;
      if (!ctx || !this.enabled) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now);
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(freq * 2, now);

      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1900, now);
      filter.frequency.exponentialRampToValueAtTime(420, now + duration);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainAmt, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc2.start(now);
      osc.stop(now + duration + 0.02);
      osc2.stop(now + duration + 0.02);
    }

    _playPadTone(freq, gainAmt, duration) {
      const ctx = this.ctx;
      if (!ctx || !this.enabled) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainAmt, now + 0.45);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.05);
    }

    playWaterRelease() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.14);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.18);
    }

    playBounce(bounceCount = 1) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const baseFreq = 460 + Math.min(bounceCount, 5) * 85;
      osc.type = "triangle";
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.4, now + 0.07);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    }

    playPumpRotate() {
      const nowMs = performance.now();
      if (nowMs - this.lastRotateClick < 75) return;
      this.lastRotateClick = nowMs;
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(150, now + 0.03);
      gain.gain.setValueAtTime(0.02, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
    }

    playCollect() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [587.33, 783.99, 1046.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        const t = now + idx * 0.055;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.09, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.32);
      });
    }

    playReject() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
      gain.gain.setValueAtTime(0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.2);
    }

    playKnotHit() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.18);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.22);
    }

    playVictory() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const notes = [293.66, 392.0, 440.0, 587.33, 783.99, 880.0];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = now + i * 0.09;
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.1, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.6);
      });
    }

    playGameOver() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const notes = [392.0, 329.63, 293.66, 220.0];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = now + i * 0.16;
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.09, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.48);
      });
    }
  }

  // =========================================================================
  // VISUAL PARTICLES, FLOATING TEXT & SCENERY
  // =========================================================================
  class Particle {
    constructor(x, y, vx, vy, radius, color, life) {
      this.x = x;
      this.y = y;
      this.vx = vx;
      this.vy = vy;
      this.radius = radius;
      this.color = color;
      this.life = life;
      this.maxLife = life;
    }

    update(dt) {
      this.vy += GRAVITY * 0.45 * dt;
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.life -= dt;
    }

    draw(ctx) {
      const alpha = clamp(this.life / this.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.radius * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  class FloatingText {
    constructor(x, y, text, color = "#ffffff") {
      this.x = x;
      this.y = y;
      this.text = text;
      this.color = color;
      this.life = 1.15;
      this.maxLife = 1.15;
    }

    update(dt) {
      this.y -= 36 * dt;
      this.life -= dt;
    }

    draw(ctx) {
      const alpha = clamp(this.life / this.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = "bold 15px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.strokeStyle = "rgba(10, 18, 14, 0.85)";
      ctx.lineWidth = 4;
      ctx.strokeText(this.text, this.x, this.y);
      ctx.fillStyle = this.color;
      ctx.fillText(this.text, this.x, this.y);
      ctx.restore();
    }
  }

  class AmbientPetal {
    constructor(isSakura = false) {
      this.isSakura = isSakura;
      this.reset(true);
    }

    reset(randomY = false) {
      this.x = Math.random() * LOGICAL_WIDTH;
      this.y = randomY ? Math.random() * LOGICAL_HEIGHT : -15;
      this.vx = -15 - Math.random() * 25;
      this.vy = 18 + Math.random() * 24;
      this.size = 3.5 + Math.random() * 4;
      this.angle = Math.random() * Math.PI * 2;
      this.spin = (Math.random() - 0.5) * 2.5;
      this.swayPhase = Math.random() * Math.PI * 2;
    }

    update(dt, t) {
      this.x += (this.vx + Math.sin(t * 1.4 + this.swayPhase) * 14) * dt;
      this.y += this.vy * dt;
      this.angle += this.spin * dt;
      if (this.y > LOGICAL_HEIGHT + 20 || this.x < -30) {
        this.reset(false);
        this.x = Math.random() * (LOGICAL_WIDTH + 160);
      }
    }

    draw(ctx) {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.angle);
      ctx.fillStyle = this.isSakura ? "rgba(255, 192, 211, 0.65)" : "rgba(143, 214, 166, 0.42)";
      ctx.beginPath();
      ctx.ellipse(0, 0, this.size, this.size * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // =========================================================================
  // GAME ENTITIES
  // =========================================================================
  class WaterParcel {
    constructor(x, y, vx, vy) {
      this.x = x;
      this.y = y;
      this.vx = vx;
      this.vy = vy;
      this.radius = 10;
      this.bumperBounces = 0;
      this.lastBumperId = -1;
      this.lastBounceTime = 0;
      this.cisternRejectCooldown = 0;
      this.capturedBy = null;
      this.captureProgress = 0;
      this.stallTimer = 0;
      this.alive = true;
      this.trail = [];
      this.age = 0;
    }

    recordTrail() {
      this.trail.push({ x: this.x, y: this.y });
      if (this.trail.length > 9) this.trail.shift();
    }

    draw(ctx) {
      const charged = this.bumperBounces > 0;
      // Trail
      for (let i = 0; i < this.trail.length; i++) {
        const pt = this.trail[i];
        const ratio = (i + 1) / this.trail.length;
        ctx.fillStyle = charged
          ? `rgba(116, 240, 255, ${ratio * 0.28})`
          : `rgba(74, 179, 244, ${ratio * 0.22})`;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, this.radius * ratio * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.save();
      ctx.translate(this.x, this.y);

      // Outer aura when bounced off a bumper (ready for cistern!)
      if (charged) {
        const pulse = 1 + Math.sin(this.age * 10) * 0.12;
        ctx.fillStyle = "rgba(255, 224, 130, 0.34)";
        ctx.beginPath();
        ctx.arc(0, 0, this.radius * 1.65 * pulse, 0, Math.PI * 2);
        ctx.fill();
      }

      const grad = ctx.createRadialGradient(-3, -3, 2, 0, 0, this.radius);
      if (charged) {
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.4, "#8ff5ff");
        grad.addColorStop(1, "#129ad6");
      } else {
        grad.addColorStop(0, "#e2f6ff");
        grad.addColorStop(0.45, "#56ccf2");
        grad.addColorStop(1, "#186fa8");
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = charged ? "#ffe082" : "rgba(255, 255, 255, 0.65)";
      ctx.lineWidth = charged ? 2 : 1.2;
      ctx.stroke();

      // Specular highlight
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      ctx.ellipse(-3.2, -3.4, 3.1, 1.8, -0.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  class ScrewPump {
    constructor(config, index) {
      this.index = index;
      this.x = config.x;
      this.y = config.y;
      this.angle = config.angle ?? 0.25; // radians from straight up (-1.25..+1.25)
      this.minAngle = config.minAngle ?? -1.25;
      this.maxAngle = config.maxAngle ?? 1.25;
      this.bounds = {
        minX: config.minX ?? config.x - 100,
        maxX: config.maxX ?? config.x + 100,
        minY: config.minY ?? config.y - 30,
        maxY: config.maxY ?? config.y + 30
      };
      this.barrelLength = 108;
      this.barrelWidth = 30;
      this.launchSpeed = config.launchSpeed ?? 745;
      this.helixPhase = Math.random() * Math.PI * 2;
      this.ejectCooldown = 0;
    }

    getDir() {
      return {
        x: Math.sin(this.angle),
        y: -Math.cos(this.angle)
      };
    }

    getIntakePos() {
      const d = this.getDir();
      return {
        x: this.x - d.x * (this.barrelLength * 0.48),
        y: this.y - d.y * (this.barrelLength * 0.48)
      };
    }

    getSpoutPos() {
      const d = this.getDir();
      return {
        x: this.x + d.x * (this.barrelLength * 0.54),
        y: this.y + d.y * (this.barrelLength * 0.54)
      };
    }

    moveBy(dx, dy) {
      this.x = clamp(this.x + dx, this.bounds.minX, this.bounds.maxX);
      this.y = clamp(this.y + dy, this.bounds.minY, this.bounds.maxY);
    }

    rotateBy(delta) {
      this.angle = clamp(this.angle + delta, this.minAngle, this.maxAngle);
    }

    update(dt) {
      this.helixPhase += dt * 11;
      if (this.ejectCooldown > 0) this.ejectCooldown -= dt;
    }

    draw(ctx, isSelected) {
      // Draw movable terrace track guide if selected
      if (isSelected) {
        ctx.save();
        ctx.strokeStyle = "rgba(230, 184, 92, 0.32)";
        ctx.setLineDash([6, 6]);
        ctx.lineWidth = 2;
        ctx.strokeRect(
          this.bounds.minX - 18,
          this.bounds.minY - 18,
          this.bounds.maxX - this.bounds.minX + 36,
          this.bounds.maxY - this.bounds.minY + 36
        );
        ctx.setLineDash([]);

        // Trajectory preview arc
        this.drawTrajectoryPreview(ctx);
        ctx.restore();
      }

      const intake = this.getIntakePos();

      // Intake glow ring
      ctx.save();
      const intakePulse = 26 + Math.sin(this.helixPhase * 0.6) * 3;
      const igrad = ctx.createRadialGradient(intake.x, intake.y, 4, intake.x, intake.y, intakePulse);
      igrad.addColorStop(0, "rgba(86, 204, 242, 0.45)");
      igrad.addColorStop(1, "rgba(86, 204, 242, 0)");
      ctx.fillStyle = igrad;
      ctx.beginPath();
      ctx.arc(intake.x, intake.y, intakePulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Draw Screw-Pump Body
      ctx.save();
      ctx.translate(this.x, this.y);

      // Selection ring & rotation gizmo handle
      if (isSelected) {
        ctx.strokeStyle = "rgba(230, 184, 92, 0.75)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 68, 0, Math.PI * 2);
        ctx.stroke();

        // Rotation handle knob along the spout direction
        const d = this.getDir();
        const hx = d.x * 68;
        const hy = d.y * 68;
        ctx.fillStyle = "#e6b85c";
        ctx.beginPath();
        ctx.arc(hx, hy, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#1b2c23";
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Base wooden cradle stand
      ctx.fillStyle = "#5c3d28";
      ctx.strokeStyle = "#2b1b10";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-22, 10, 44, 14, 5);
      ctx.fill();
      ctx.stroke();

      // Rotate barrel
      ctx.rotate(this.angle);

      const halfL = this.barrelLength * 0.5;
      const halfW = this.barrelWidth * 0.5;

      // Glass outer cylinder
      ctx.fillStyle = "rgba(180, 232, 248, 0.2)";
      ctx.strokeStyle = isSelected ? "#ffd578" : "#9ec2b0";
      ctx.lineWidth = isSelected ? 2.6 : 1.8;
      ctx.beginPath();
      ctx.roundRect(-halfW, -halfL, this.barrelWidth, this.barrelLength, 8);
      ctx.fill();
      ctx.stroke();

      // Central brass axle
      ctx.fillStyle = "#b8893a";
      ctx.fillRect(-3, -halfL + 4, 6, this.barrelLength - 8);

      // Animated rotating Archimedes helix coils (clipped inside barrel)
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-halfW + 2, -halfL + 6, this.barrelWidth - 4, this.barrelLength - 12, 6);
      ctx.clip();

      const spacing = 18;
      const offset = ((this.helixPhase * 7) % spacing);
      ctx.strokeStyle = "#e3b764";
      ctx.lineWidth = 4.2;
      for (let py = halfL + spacing; py >= -halfL - spacing; py -= spacing) {
        const yPos = py - offset;
        ctx.beginPath();
        ctx.moveTo(-halfW + 3, yPos + 7);
        ctx.quadraticCurveTo(0, yPos - 2, halfW - 3, yPos - 7);
        ctx.stroke();
      }
      ctx.restore();

      // Bamboo collars at intake & nozzle
      ctx.fillStyle = "#6c8c58";
      ctx.strokeStyle = "#2a3e20";
      ctx.lineWidth = 1.6;
      // Top nozzle
      ctx.beginPath();
      ctx.roundRect(-halfW - 2, -halfL - 5, this.barrelWidth + 4, 12, 4);
      ctx.fill();
      ctx.stroke();
      // Bottom intake funnel
      ctx.beginPath();
      ctx.moveTo(-halfW - 6, halfL + 7);
      ctx.lineTo(halfW + 6, halfL + 7);
      ctx.lineTo(halfW + 2, halfL - 5);
      ctx.lineTo(-halfW - 2, halfL - 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Pivot bolt
      ctx.fillStyle = "#e6b85c";
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Pump label badge
      ctx.save();
      ctx.fillStyle = isSelected ? "#ffe394" : "rgba(240, 235, 220, 0.75)";
      ctx.font = "bold 11px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`PUMP ${this.index + 1}`, this.x, this.y + 42);
      ctx.restore();
    }

    drawTrajectoryPreview(ctx) {
      const spout = this.getSpoutPos();
      const d = this.getDir();
      let px = spout.x;
      let py = spout.y;
      let vx = d.x * this.launchSpeed;
      let vy = d.y * this.launchSpeed;
      const stepDt = 0.045;

      ctx.save();
      for (let i = 1; i <= 16; i++) {
        vy += GRAVITY * stepDt;
        px += vx * stepDt;
        py += vy * stepDt;
        const alpha = (1 - i / 17) * 0.65;
        ctx.fillStyle = `rgba(130, 230, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  class BumperWall {
    constructor(config, id) {
      this.id = id;
      this.x = config.x;
      this.y = config.y;
      this.length = config.length;
      this.thickness = config.thickness ?? 22;
      this.angle = config.angle;
      this.restitution = config.restitution ?? 0.9;
      this.flash = 0;
    }

    update(dt) {
      if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 3.5);
    }

    draw(ctx) {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.angle);

      const hw = this.length * 0.5;
      const hh = this.thickness * 0.5;

      // Shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
      ctx.beginPath();
      ctx.roundRect(-hw + 3, -hh + 4, this.length, this.thickness, 9);
      ctx.fill();

      // Stone gradient
      const grad = ctx.createLinearGradient(0, -hh, 0, hh);
      if (this.flash > 0) {
        grad.addColorStop(0, "#b8f2e6");
        grad.addColorStop(1, "#5ca4a9");
      } else {
        grad.addColorStop(0, "#8f9b97");
        grad.addColorStop(0.5, "#67736f");
        grad.addColorStop(1, "#454f4c");
      }

      ctx.fillStyle = grad;
      ctx.strokeStyle = this.flash > 0 ? "#ffe082" : "#2e3533";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, this.length, this.thickness, 9);
      ctx.fill();
      ctx.stroke();

      // Decorative moss & bounce-rune line
      ctx.strokeStyle = this.flash > 0 ? "#ffffff" : "rgba(126, 222, 175, 0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-hw + 14, 0);
      ctx.lineTo(hw - 14, 0);
      ctx.stroke();

      // Moss dots on top edge
      ctx.fillStyle = "#529b6b";
      for (let mx = -hw + 20; mx <= hw - 20; mx += 34) {
        ctx.beginPath();
        ctx.ellipse(mx, -hh + 2, 8, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  class Platform {
    constructor(config) {
      this.x = config.x;
      this.y = config.y;
      this.width = config.width;
      this.height = config.height ?? 18;
      this.angle = config.angle ?? 0;
      this.flowX = config.flowX ?? 0; // gentle downstream water channel push
      this.restitution = config.restitution ?? 0.35;
      this.isChannel = Boolean(config.isChannel);
    }

    draw(ctx, time) {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.angle);

      const hw = this.width * 0.5;
      const hh = this.height * 0.5;

      // Wooden beam
      const grad = ctx.createLinearGradient(0, -hh, 0, hh);
      grad.addColorStop(0, "#8b5e3c");
      grad.addColorStop(1, "#553620");

      ctx.fillStyle = grad;
      ctx.strokeStyle = "#2b1a0e";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, this.width, this.height, 6);
      ctx.fill();
      ctx.stroke();

      // Wood grain lines
      ctx.strokeStyle = "rgba(43, 26, 14, 0.35)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-hw + 10, -2);
      ctx.lineTo(hw - 10, -2);
      ctx.moveTo(-hw + 22, 4);
      ctx.lineTo(hw - 16, 4);
      ctx.stroke();

      // Animated water stream shimmer on top if channel
      if (this.isChannel) {
        ctx.fillStyle = "rgba(86, 204, 242, 0.42)";
        ctx.fillRect(-hw + 4, -hh - 3, this.width - 8, 4);

        const dir = this.flowX >= 0 ? 1 : -1;
        ctx.fillStyle = "rgba(210, 245, 255, 0.7)";
        const span = this.width - 24;
        for (let i = 0; i < 4; i++) {
          const offset = ((time * 55 * dir + i * (span / 4)) % span + span) % span;
          const rx = -hw + 12 + offset;
          ctx.beginPath();
          ctx.ellipse(rx, -hh - 1.5, 9, 1.8, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }
  }

  class WaterSource {
    constructor(config, index) {
      this.index = index;
      this.x = config.x;
      this.y = config.y;
      this.vx = config.vx ?? 80;
      this.vy = config.vy ?? 10;
      this.cooldown = 0;
      this.pulse = 0;
    }

    update(dt) {
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
      this.pulse += dt * 3;
    }

    canRelease() {
      return this.cooldown <= 0;
    }

    draw(ctx, isActiveSource) {
      const dir = this.vx >= 0 ? 1 : -1;
      ctx.save();
      ctx.translate(this.x, this.y);

      // Highlight halo when active source for SPACE
      if (isActiveSource) {
        const r = 24 + Math.sin(this.pulse) * 3;
        ctx.strokeStyle = "rgba(86, 204, 242, 0.7)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Bamboo shishi-odoshi spout
      ctx.save();
      ctx.rotate(dir * 0.25);
      ctx.fillStyle = "#6c9253";
      ctx.strokeStyle = "#2c4020";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-22, -8, 44, 16, 4);
      ctx.fill();
      ctx.stroke();

      // Bamboo joint ring
      ctx.fillStyle = "#4d6d39";
      ctx.fillRect(-3, -9, 6, 18);
      ctx.restore();

      // Droplet icon at tip
      ctx.fillStyle = this.canRelease() ? "#74d8ff" : "rgba(116, 216, 255, 0.4)";
      ctx.beginPath();
      ctx.arc(dir * 20, 6, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  class BranchObstacle {
    constructor(config) {
      this.kind = config.kind || "static"; // static | moving | growing | beam
      this.baseX = config.x;
      this.baseY = config.y;
      this.x = config.x;
      this.y = config.y;
      this.baseRadius = config.radius ?? 24;
      this.radius = this.baseRadius;
      this.maxRadius = config.maxRadius ?? 38;
      this.minRadius = config.minRadius ?? 12;
      this.width = config.width ?? 76;
      this.height = config.height ?? 18;
      this.angle = config.angle ?? 0;
      this.moveX = config.moveX ?? 0;
      this.moveY = config.moveY ?? 0;
      this.speed = config.speed ?? 1.5;
      this.phase = config.phase ?? 0;
      this.vx = 0;
      this.vy = 0;
    }

    update(dt, t) {
      const prevX = this.x;
      const prevY = this.y;

      if (this.kind === "moving" || this.kind === "beam") {
        const s = Math.sin(t * this.speed + this.phase);
        this.x = this.baseX + this.moveX * s;
        this.y = this.baseY + this.moveY * s;
      }

      if (this.kind === "growing") {
        const wave = 0.5 + 0.5 * Math.sin(t * this.speed + this.phase);
        this.radius = lerp(this.minRadius, this.maxRadius, wave);
      }

      if (dt > 0) {
        this.vx = (this.x - prevX) / dt;
        this.vy = (this.y - prevY) / dt;
      }
    }

    checkCollision(parcel) {
      if (this.kind === "beam") {
        return resolveCircleOBB(parcel.x, parcel.y, parcel.radius, this.x, this.y, this.width, this.height, this.angle);
      }
      const rSum = parcel.radius + this.radius;
      const d2 = distSq(parcel.x, parcel.y, this.x, this.y);
      if (d2 < rSum * rSum) {
        const d = Math.max(0.001, Math.sqrt(d2));
        return {
          nx: (parcel.x - this.x) / d,
          ny: (parcel.y - this.y) / d,
          penetration: rSum - d
        };
      }
      return null;
    }

    draw(ctx, t) {
      ctx.save();
      ctx.translate(this.x, this.y);

      if (this.kind === "beam") {
        ctx.rotate(this.angle);
        const hw = this.width * 0.5;
        const hh = this.height * 0.5;
        ctx.fillStyle = "#3f2419";
        ctx.strokeStyle = "#8a2d2d";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-hw, -hh, this.width, this.height, 8);
        ctx.fill();
        ctx.stroke();

        // Thorns along beam
        ctx.fillStyle = "#b83b3b";
        for (let tx = -hw + 12; tx <= hw - 12; tx += 18) {
          ctx.beginPath();
          ctx.moveTo(tx - 4, -hh);
          ctx.lineTo(tx, -hh - 7);
          ctx.lineTo(tx + 4, -hh);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(tx - 4, hh);
          ctx.lineTo(tx, hh + 7);
          ctx.lineTo(tx + 4, hh);
          ctx.fill();
        }
        ctx.restore();
        return;
      }

      // Danger aura for growing/moving knots
      const glowAlpha = this.kind === "growing" ? 0.16 + 0.14 * Math.sin(t * 5) : 0.14;
      ctx.fillStyle = `rgba(218, 68, 68, ${glowAlpha})`;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius + 8, 0, Math.PI * 2);
      ctx.fill();

      // Thorny spokes
      const spikes = 8;
      ctx.fillStyle = "#52251d";
      for (let i = 0; i < spikes; i++) {
        const a = (i / spikes) * Math.PI * 2 + t * 0.35;
        const inner = this.radius * 0.72;
        const outer = this.radius + 6;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a - 0.18) * inner, Math.sin(a - 0.18) * inner);
        ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
        ctx.lineTo(Math.cos(a + 0.18) * inner, Math.sin(a + 0.18) * inner);
        ctx.closePath();
        ctx.fill();
      }

      // Gnarled branch knot core
      const grad = ctx.createRadialGradient(-this.radius * 0.25, -this.radius * 0.25, 2, 0, 0, this.radius);
      grad.addColorStop(0, "#7c3f2e");
      grad.addColorStop(0.6, "#4d2318");
      grad.addColorStop(1, "#2a120c");
      ctx.fillStyle = grad;
      ctx.strokeStyle = "#b84038";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Spiral bark swirl
      ctx.strokeStyle = "rgba(255, 160, 140, 0.32)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius * 0.48, 0.3, Math.PI * 1.4);
      ctx.stroke();

      ctx.restore();
    }
  }

  class Cistern {
    constructor(config, target) {
      this.x = config.x;
      this.y = config.y;
      this.width = config.width ?? 116;
      this.height = config.height ?? 74;
      this.target = target;
      this.collected = 0;
      this.visualFill = 0;
      this.wavePhase = 0;
      this.pulse = 0;
    }

    update(dt) {
      this.wavePhase += dt * 3.8;
      if (this.pulse > 0) this.pulse = Math.max(0, this.pulse - dt * 2.5);
      const targetRatio = clamp(this.collected / Math.max(1, this.target), 0, 1);
      this.visualFill = lerp(this.visualFill, targetRatio, Math.min(1, dt * 6));
    }

    checkParcel(parcel) {
      const hw = this.width * 0.5;
      const hh = this.height * 0.5;
      const mouthLeft = this.x - hw + 10;
      const mouthRight = this.x + hw - 10;
      const mouthTop = this.y - hh - 6;
      const mouthBottom = this.y - hh + 28;

      // Mouth capture check
      if (
        parcel.x >= mouthLeft &&
        parcel.x <= mouthRight &&
        parcel.y + parcel.radius >= mouthTop &&
        parcel.y - parcel.radius <= mouthBottom
      ) {
        if (parcel.bumperBounces >= 1) {
          return "COLLECT";
        }
        if (parcel.cisternRejectCooldown <= 0) {
          return "REJECT";
        }
      }

      // Outer stone walls of cistern (sides & bottom)
      const hitBody = resolveCircleOBB(parcel.x, parcel.y, parcel.radius, this.x, this.y + 8, this.width, this.height - 14, 0);
      if (hitBody) {
        return { hit: hitBody };
      }

      return null;
    }

    draw(ctx) {
      const hw = this.width * 0.5;
      const hh = this.height * 0.5;

      ctx.save();
      ctx.translate(this.x, this.y);

      // Subtle glowing halo when pulsing on collection
      if (this.pulse > 0) {
        ctx.fillStyle = `rgba(116, 240, 255, ${this.pulse * 0.35})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, hw + 22, hh + 20, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cistern interior background
      ctx.fillStyle = "#16262a";
      ctx.beginPath();
      ctx.roundRect(-hw + 6, -hh + 6, this.width - 12, this.height - 10, [4, 4, 14, 14]);
      ctx.fill();

      // Animated rising water fill inside cistern
      if (this.visualFill > 0.01) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(-hw + 7, -hh + 8, this.width - 14, this.height - 13, [2, 2, 12, 12]);
        ctx.clip();

        const maxWaterH = this.height - 18;
        const waterH = maxWaterH * this.visualFill;
        const topY = hh - 5 - waterH;

        const wGrad = ctx.createLinearGradient(0, topY, 0, hh);
        wGrad.addColorStop(0, "#7ee8fa");
        wGrad.addColorStop(1, "#187bcd");
        ctx.fillStyle = wGrad;

        ctx.beginPath();
        ctx.moveTo(-hw, hh);
        for (let wx = -hw; wx <= hw; wx += 8) {
          const wy = topY + Math.sin(wx * 0.11 + this.wavePhase) * 2.5;
          ctx.lineTo(wx, wy);
        }
        ctx.lineTo(hw, hh);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Carved stone outer rim (U-shaped basin)
      ctx.strokeStyle = "#8ca198";
      ctx.lineWidth = 8;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(-hw + 4, -hh + 4);
      ctx.lineTo(-hw + 4, hh - 10);
      ctx.quadraticCurveTo(-hw + 4, hh, -hw + 16, hh);
      ctx.lineTo(hw - 16, hh);
      ctx.quadraticCurveTo(hw - 4, hh, hw - 4, hh - 10);
      ctx.lineTo(hw - 4, -hh + 4);
      ctx.stroke();

      // Gold rim accents
      ctx.strokeStyle = "#e6b85c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-hw - 2, -hh + 2);
      ctx.lineTo(-hw + 12, -hh + 2);
      ctx.moveTo(hw - 12, -hh + 2);
      ctx.lineTo(hw + 2, -hh + 2);
      ctx.stroke();

      // Target counter badge on cistern
      ctx.fillStyle = "rgba(12, 22, 18, 0.85)";
      ctx.strokeStyle = "rgba(230, 184, 92, 0.65)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-34, hh + 8, 68, 22, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#e8f6ff";
      ctx.font = "bold 12px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`CISTERN ${this.collected}/${this.target}`, 0, hh + 23);

      ctx.restore();
    }
  }

  // =========================================================================
  // LEVEL DEFINITIONS (3 Complete, Verified Playable Levels)
  // =========================================================================
  const LEVELS = [
    {
      id: 1,
      name: "Peaceful Bonsai Garden",
      difficulty: "Easy",
      target: 5,
      timeLimit: 120,
      theme: {
        skyTop: "#152b26",
        skyMid: "#24473d",
        skyBot: "#3b6553",
        sunColor: "rgba(255, 225, 165, 0.85)",
        sunPos: { x: 240, y: 150 },
        isSakura: false
      },
      bonsaiTrees: [
        { x: 165, y: 510, scale: 1.05, foliage: "#3b8a63" },
        { x: 1120, y: 540, scale: 1.25, foliage: "#2d7050" }
      ],
      sources: [
        { x: 98, y: 536, vx: 95, vy: 8 }
      ],
      platforms: [
        // Lower water channel leading to Screw-Pump 1
        { x: 270, y: 590, width: 390, height: 18, angle: 0.04, isChannel: true, flowX: 60 },
        // End-stop lip so water pools cleanly at right end of channel
        { x: 468, y: 576, width: 16, height: 38, angle: 0, isChannel: false },
        // Wooden terrace shelf beneath the cistern (also blocks direct low shots!)
        { x: 1015, y: 390, width: 220, height: 18, angle: 0, isChannel: false }
      ],
      pumps: [
        { x: 375, y: 538, minX: 205, maxX: 435, minY: 505, maxY: 562, angle: 0.30, launchSpeed: 765 }
      ],
      bumpers: [
        // Bumper 1: Upper-center angled stone wall that banks Pump 1 shots rightwards into the cistern!
        { x: 565, y: 192, length: 195, thickness: 22, angle: -0.40, restitution: 0.92 },
        // Bumper 2: Upper-right angled backboard stone wall for high/double-bank shots into cistern
        { x: 1095, y: 205, length: 175, thickness: 22, angle: 0.85, restitution: 0.90 }
      ],
      obstacles: [
        // Gentle static knot tucked away on the lower-right side to introduce obstacle awareness
        { kind: "static", x: 740, y: 515, radius: 24 }
      ],
      cistern: { x: 1015, y: 332, width: 118, height: 74 }
    },
    {
      id: 2,
      name: "Twisted Branch Challenge",
      difficulty: "Medium",
      target: 10,
      timeLimit: 110,
      theme: {
        skyTop: "#1f2433",
        skyMid: "#394452",
        skyBot: "#6d6056",
        sunColor: "rgba(255, 191, 128, 0.85)",
        sunPos: { x: 640, y: 140 },
        isSakura: false
      },
      bonsaiTrees: [
        { x: 135, y: 505, scale: 1.0, foliage: "#3b7f5a" },
        { x: 640, y: 635, scale: 0.95, foliage: "#4d8a5c" },
        { x: 1145, y: 505, scale: 1.05, foliage: "#356e51" }
      ],
      sources: [
        // Channel 1 (Left)
        { x: 92, y: 540, vx: 95, vy: 8 },
        // Channel 2 (Right)
        { x: 1188, y: 540, vx: -95, vy: 8 }
      ],
      platforms: [
        // Left water channel
        { x: 245, y: 595, width: 350, height: 18, angle: 0.04, isChannel: true, flowX: 62 },
        { x: 422, y: 580, width: 16, height: 38, angle: 0 },
        // Right water channel
        { x: 1035, y: 595, width: 350, height: 18, angle: -0.04, isChannel: true, flowX: -62 },
        { x: 858, y: 580, width: 16, height: 38, angle: 0 },
        // Central elevated wooden canopy supporting the cistern (prevents direct vertical entry!)
        { x: 640, y: 274, width: 200, height: 18, angle: 0 }
      ],
      pumps: [
        { x: 345, y: 542, minX: 180, maxX: 398, minY: 505, maxY: 565, angle: 0.25, launchSpeed: 770 },
        { x: 935, y: 542, minX: 882, maxX: 1100, minY: 505, maxY: 565, angle: -0.25, launchSpeed: 770 }
      ],
      bumpers: [
        // Upper-left stone bumper
        { x: 370, y: 152, length: 165, thickness: 22, angle: -0.45, restitution: 0.91 },
        // Upper-right stone bumper
        { x: 910, y: 152, length: 165, thickness: 22, angle: 0.45, restitution: 0.91 },
        // Top-center ceiling reflector above cistern
        { x: 640, y: 95, length: 160, thickness: 20, angle: 0.0, restitution: 0.92 }
      ],
      obstacles: [
        // Moving branch knots guarding left, center, and right air paths
        { kind: "moving", x: 445, y: 360, radius: 24, moveX: 0, moveY: 75, speed: 1.5, phase: 0 },
        { kind: "moving", x: 835, y: 360, radius: 24, moveX: 0, moveY: 75, speed: 1.5, phase: 2.2 },
        { kind: "moving", x: 640, y: 405, radius: 22, moveX: 95, moveY: 0, speed: 1.65, phase: 1.1 }
      ],
      cistern: { x: 640, y: 218, width: 116, height: 72 }
    },
    {
      id: 3,
      name: "Master of Bonsai Archimedes",
      difficulty: "Hard",
      target: 15,
      timeLimit: 135,
      theme: {
        skyTop: "#1a182e",
        skyMid: "#362b48",
        skyBot: "#5c3d52",
        sunColor: "rgba(255, 198, 214, 0.85)",
        sunPos: { x: 980, y: 145 },
        isSakura: true
      },
      bonsaiTrees: [
        { x: 110, y: 525, scale: 0.95, foliage: "#9e4f6e" },
        { x: 475, y: 635, scale: 0.85, foliage: "#3b7f5a" },
        { x: 1150, y: 375, scale: 0.95, foliage: "#a65678" }
      ],
      sources: [
        // Collection Point 1 (Bottom-Left)
        { x: 84, y: 562, vx: 90, vy: 8 },
        // Collection Point 2 (Bottom-Center)
        { x: 500, y: 566, vx: 85, vy: 8 },
        // Collection Point 3 (Mid-Right Terrace)
        { x: 1190, y: 392, vx: -90, vy: 8 }
      ],
      platforms: [
        // Left lower channel
        { x: 215, y: 615, width: 290, height: 18, angle: 0.03, isChannel: true, flowX: 55 },
        { x: 362, y: 600, width: 16, height: 36, angle: 0 },
        // Center lower channel
        { x: 625, y: 618, width: 280, height: 18, angle: 0.0, isChannel: true, flowX: 35 },
        { x: 766, y: 603, width: 16, height: 36, angle: 0 },
        { x: 484, y: 603, width: 16, height: 36, angle: 0 },
        // Mid-Right elevated terrace channel
        { x: 1085, y: 448, width: 260, height: 18, angle: -0.03, isChannel: true, flowX: -55 },
        { x: 954, y: 433, width: 16, height: 36, angle: 0 },
        // Wooden terrace shelf directly beneath the Final Upper Cistern
        { x: 755, y: 262, width: 190, height: 18, angle: 0 }
      ],
      pumps: [
        { x: 255, y: 562, minX: 145, maxX: 335, minY: 525, maxY: 585, angle: 0.34, launchSpeed: 785 },
        { x: 585, y: 565, minX: 520, maxX: 735, minY: 528, maxY: 588, angle: -0.16, launchSpeed: 810 },
        { x: 1055, y: 395, minX: 980, maxX: 1145, minY: 360, maxY: 418, angle: -0.45, launchSpeed: 765 }
      ],
      bumpers: [
        // 5 angled stone bumper walls across the multi-terrace garden
        { x: 315, y: 245, length: 155, thickness: 20, angle: -0.42, restitution: 0.92 },
        { x: 545, y: 125, length: 170, thickness: 20, angle: -0.58, restitution: 0.92 },
        { x: 770, y: 86, length: 165, thickness: 20, angle: 0.12, restitution: 0.92 },
        { x: 1055, y: 135, length: 165, thickness: 20, angle: 0.48, restitution: 0.92 },
        { x: 500, y: 375, length: 130, thickness: 20, angle: -0.40, restitution: 0.90 }
      ],
      obstacles: [
        // Rapidly growing branch knots
        { kind: "growing", x: 395, y: 445, minRadius: 11, maxRadius: 36, speed: 1.8, phase: 0 },
        { kind: "growing", x: 630, y: 345, minRadius: 12, maxRadius: 38, speed: 2.0, phase: 1.6 },
        { kind: "growing", x: 910, y: 300, minRadius: 11, maxRadius: 35, speed: 1.85, phase: 3.1 },
        // Moving obstacles (swaying branch beam + patrolling branch knot)
        { kind: "beam", x: 455, y: 215, width: 78, height: 18, angle: 0.08, moveX: 85, moveY: 0, speed: 1.35, phase: 0.5 },
        { kind: "moving", x: 915, y: 195, radius: 21, moveX: 48, moveY: 36, speed: 1.65, phase: 2.0 }
      ],
      cistern: { x: 755, y: 206, width: 116, height: 72 }
    }
  ];

  // =========================================================================
  // MAIN GAME CONTROLLER
  // =========================================================================
  class Game {
    constructor() {
      this.canvas = document.getElementById("gameCanvas");
      this.ctx = this.canvas.getContext("2d");
      this.audio = new AudioEngine();

      this.state = STATES.MENU;
      this.currentLevelIndex = 0;
      this.time = 0;
      this.timeLeft = 0;
      this.score = 0;
      this.releasedCount = 0;
      this.selectedPumpIndex = 0;
      this.activeSourceIndex = 0;

      // Best scores persisted in memory (+ localStorage if available)
      this.bestScores = [0, 0, 0];
      this.loadProgress();

      // Entities
      this.levelData = null;
      this.pumps = [];
      this.bumpers = [];
      this.platforms = [];
      this.sources = [];
      this.obstacles = [];
      this.cistern = null;
      this.parcels = [];
      this.particles = [];
      this.floatingTexts = [];
      this.ambientPetals = [];

      // Input state
      this.keys = new Set();
      this.dragState = null; // { type: 'move'|'rotate', pumpIndex, offsetX, offsetY }

      // Bind DOM elements
      this.ui = {
        hud: document.getElementById("hud"),
        controlBar: document.getElementById("controlBar"),
        hudLevel: document.getElementById("hudLevel"),
        hudCollected: document.getElementById("hudCollected"),
        hudTarget: document.getElementById("hudTarget"),
        hudTimer: document.getElementById("hudTimer"),
        timerPill: document.getElementById("timerPill"),
        hudScore: document.getElementById("hudScore"),
        hudSoundBtn: document.getElementById("hudSoundBtn"),
        mainMenu: document.getElementById("mainMenu"),
        instructionsModal: document.getElementById("instructionsModal"),
        pauseOverlay: document.getElementById("pauseOverlay"),
        gameOverOverlay: document.getElementById("gameOverOverlay"),
        victoryOverlay: document.getElementById("victoryOverlay"),
        finalVictoryOverlay: document.getElementById("finalVictoryOverlay"),
        btnMenuSound: document.getElementById("btnMenuSound"),
        btnPauseSound: document.getElementById("btnPauseSound")
      };

      this.setupEventListeners();
      this.updateSoundButtons();
      this.refreshMenuBestScores();

      // Init decorative background petals for menu
      for (let i = 0; i < 18; i++) {
        this.ambientPetals.push(new AmbientPetal(false));
      }

      this.lastFrameTime = performance.now();
      requestAnimationFrame((ts) => this.loop(ts));
    }

    loadProgress() {
      try {
        const raw = localStorage.getItem("bonsai_archimedes_best");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length === 3) {
            this.bestScores = parsed.map((n) => Number(n) || 0);
          }
        }
      } catch (_) {
        // Ignore storage restrictions
      }
    }

    saveProgress() {
      try {
        localStorage.setItem("bonsai_archimedes_best", JSON.stringify(this.bestScores));
      } catch (_) {
        // Ignore storage restrictions
      }
    }

    refreshMenuBestScores() {
      for (let i = 0; i < 3; i++) {
        const el = document.getElementById(`bestLevel${i}`);
        if (el) {
          el.textContent = this.bestScores[i] > 0 ? `Best: ${this.bestScores[i]} pts ✓` : "Best: —";
        }
      }
    }

    setupEventListeners() {
      // Menu buttons
      document.getElementById("btnPlay").addEventListener("click", () => {
        this.audio.ensureContext();
        this.audio.startMusic();
        this.startLevel(0);
      });

      document.querySelectorAll(".level-card").forEach((card) => {
        card.addEventListener("click", () => {
          const idx = Number(card.dataset.level) || 0;
          this.audio.ensureContext();
          this.audio.startMusic();
          this.startLevel(idx);
        });
      });

      const openInstructions = () => {
        this.ui.instructionsModal.classList.remove("hidden");
      };
      document.getElementById("btnInstructions").addEventListener("click", openInstructions);
      document.getElementById("btnPauseInstructions").addEventListener("click", openInstructions);
      document.getElementById("btnCloseInstructions").addEventListener("click", () => {
        this.ui.instructionsModal.classList.add("hidden");
      });

      const toggleSound = () => {
        this.audio.setEnabled(!this.audio.enabled);
        this.updateSoundButtons();
      };
      document.getElementById("btnMenuSound").addEventListener("click", toggleSound);
      document.getElementById("btnPauseSound").addEventListener("click", toggleSound);
      this.ui.hudSoundBtn.addEventListener("click", toggleSound);

      // HUD & Control Bar buttons
      document.getElementById("hudPauseBtn").addEventListener("click", () => this.togglePause());
      document.getElementById("hudRestartBtn").addEventListener("click", () => this.restartLevel());

      document.getElementById("btnRotateLeft").addEventListener("click", () => {
        if (this.state === STATES.PLAYING) {
          this.rotateSelectedPump(-0.12);
        }
      });
      document.getElementById("btnRotateRight").addEventListener("click", () => {
        if (this.state === STATES.PLAYING) {
          this.rotateSelectedPump(0.12);
        }
      });
      document.getElementById("btnSwitchMech").addEventListener("click", () => {
        if (this.state === STATES.PLAYING) {
          this.switchMechanism();
        }
      });
      document.getElementById("btnReleaseWater").addEventListener("click", () => {
        if (this.state === STATES.PLAYING) {
          this.releaseWater();
        }
      });

      // Pause / GameOver / Victory buttons
      document.getElementById("btnResume").addEventListener("click", () => this.togglePause());
      document.getElementById("btnPauseRestart").addEventListener("click", () => this.restartLevel());
      document.getElementById("btnPauseMenu").addEventListener("click", () => this.showMainMenu());

      document.getElementById("btnRetry").addEventListener("click", () => this.restartLevel());
      document.getElementById("btnFailMenu").addEventListener("click", () => this.showMainMenu());

      document.getElementById("btnNextLevel").addEventListener("click", () => {
        if (this.currentLevelIndex + 1 < LEVELS.length) {
          this.startLevel(this.currentLevelIndex + 1);
        } else {
          this.showMainMenu();
        }
      });
      document.getElementById("btnVicReplay").addEventListener("click", () => this.restartLevel());
      document.getElementById("btnVicMenu").addEventListener("click", () => this.showMainMenu());

      document.getElementById("btnFinalReplay").addEventListener("click", () => this.restartLevel());
      document.getElementById("btnFinalMenu").addEventListener("click", () => this.showMainMenu());

      // Keyboard controls
      window.addEventListener("keydown", (e) => {
        const key = e.key;
        const lower = key.toLowerCase();

        if ([" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
          e.preventDefault();
        }

        if (key === "Escape") {
          if (!this.ui.instructionsModal.classList.contains("hidden")) {
            this.ui.instructionsModal.classList.add("hidden");
            return;
          }
          if (this.state === STATES.PLAYING || this.state === STATES.PAUSED) {
            this.togglePause();
          }
          return;
        }

        if (this.state !== STATES.PLAYING) return;

        if (lower === "r") {
          this.restartLevel();
          return;
        }
        if (lower === "e") {
          this.switchMechanism();
          return;
        }
        if (key === " " && !e.repeat) {
          this.releaseWater();
          return;
        }

        this.keys.add(lower);
        this.keys.add(key);
      });

      window.addEventListener("keyup", (e) => {
        this.keys.delete(e.key.toLowerCase());
        this.keys.delete(e.key);
      });

      window.addEventListener("blur", () => {
        this.keys.clear();
        this.dragState = null;
      });

      // Mouse controls on Canvas
      this.canvas.addEventListener("mousedown", (e) => this.onPointerDown(e));
      window.addEventListener("mousemove", (e) => this.onPointerMove(e));
      window.addEventListener("mouseup", () => this.onPointerUp());
    }

    updateSoundButtons() {
      const label = this.audio.enabled ? "🔊 Sound: ON" : "🔇 Sound: OFF";
      this.ui.btnMenuSound.textContent = label;
      this.ui.btnPauseSound.textContent = label;
      this.ui.hudSoundBtn.textContent = this.audio.enabled ? "🔊" : "🔇";
    }

    getCanvasCoords(e) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * LOGICAL_WIDTH,
        y: ((e.clientY - rect.top) / rect.height) * LOGICAL_HEIGHT
      };
    }

    onPointerDown(e) {
      if (this.state !== STATES.PLAYING) return;
      this.audio.ensureContext();
      const pos = this.getCanvasCoords(e);

      // 1. Check rotation handle on currently selected pump
      const selPump = this.pumps[this.selectedPumpIndex];
      if (selPump) {
        const d = selPump.getDir();
        const hx = selPump.x + d.x * 68;
        const hy = selPump.y + d.y * 68;
        if (distSq(pos.x, pos.y, hx, hy) <= 20 * 20) {
          this.dragState = { type: "rotate", pumpIndex: this.selectedPumpIndex };
          return;
        }
      }

      // 2. Check clicking a pump to select & drag
      for (let i = 0; i < this.pumps.length; i++) {
        const p = this.pumps[i];
        if (distSq(pos.x, pos.y, p.x, p.y) <= 56 * 56) {
          this.selectedPumpIndex = i;
          this.syncActiveSourceToPump();
          this.dragState = {
            type: "move",
            pumpIndex: i,
            offsetX: pos.x - p.x,
            offsetY: pos.y - p.y
          };
          return;
        }
      }

      // 3. Check clicking a water source spout directly
      for (let i = 0; i < this.sources.length; i++) {
        const s = this.sources[i];
        if (distSq(pos.x, pos.y, s.x, s.y) <= 34 * 34) {
          this.activeSourceIndex = i;
          this.releaseWaterFromSource(i);
          return;
        }
      }
    }

    onPointerMove(e) {
      if (this.state !== STATES.PLAYING) return;
      const pos = this.getCanvasCoords(e);

      if (this.dragState) {
        const pump = this.pumps[this.dragState.pumpIndex];
        if (!pump) return;

        if (this.dragState.type === "move") {
          pump.x = clamp(pos.x - this.dragState.offsetX, pump.bounds.minX, pump.bounds.maxX);
          pump.y = clamp(pos.y - this.dragState.offsetY, pump.bounds.minY, pump.bounds.maxY);
        } else if (this.dragState.type === "rotate") {
          const dx = pos.x - pump.x;
          const dy = pos.y - pump.y;
          // Angle relative to straight up (0, -1)
          const rawAngle = Math.atan2(dx, -dy);
          pump.angle = clamp(rawAngle, pump.minAngle, pump.maxAngle);
          this.audio.playPumpRotate();
        }
        return;
      }

      // Hover cursor hint
      let hoverInteractive = false;
      const selPump = this.pumps[this.selectedPumpIndex];
      if (selPump) {
        const d = selPump.getDir();
        if (distSq(pos.x, pos.y, selPump.x + d.x * 68, selPump.y + d.y * 68) <= 20 * 20) {
          hoverInteractive = true;
        }
      }
      for (const p of this.pumps) {
        if (distSq(pos.x, pos.y, p.x, p.y) <= 54 * 54) hoverInteractive = true;
      }
      for (const s of this.sources) {
        if (distSq(pos.x, pos.y, s.x, s.y) <= 32 * 32) hoverInteractive = true;
      }
      this.canvas.style.cursor = hoverInteractive ? "pointer" : "default";
    }

    onPointerUp() {
      this.dragState = null;
    }

    // =========================================================================
    // STATE MANAGEMENT & LEVEL LOADING
    // =========================================================================
    hideAllOverlays() {
      this.ui.mainMenu.classList.add("hidden");
      this.ui.instructionsModal.classList.add("hidden");
      this.ui.pauseOverlay.classList.add("hidden");
      this.ui.gameOverOverlay.classList.add("hidden");
      this.ui.victoryOverlay.classList.add("hidden");
      this.ui.finalVictoryOverlay.classList.add("hidden");
    }

    showMainMenu() {
      this.state = STATES.MENU;
      this.dragState = null;
      this.keys.clear();
      this.hideAllOverlays();
      this.ui.hud.classList.add("hidden");
      this.ui.controlBar.classList.add("hidden");
      this.ui.mainMenu.classList.remove("hidden");
      this.refreshMenuBestScores();
    }

    startLevel(index) {
      this.currentLevelIndex = clamp(index, 0, LEVELS.length - 1);
      const def = LEVELS[this.currentLevelIndex];
      this.levelData = def;

      this.state = STATES.PLAYING;
      this.time = 0;
      this.timeLeft = def.timeLimit;
      this.score = 0;
      this.releasedCount = 0;
      this.selectedPumpIndex = 0;
      this.activeSourceIndex = 0;
      this.dragState = null;
      this.keys.clear();

      this.pumps = def.pumps.map((p, i) => new ScrewPump(p, i));
      this.bumpers = def.bumpers.map((b, i) => new BumperWall(b, i));
      this.platforms = def.platforms.map((pl) => new Platform(pl));
      this.sources = def.sources.map((s, i) => new WaterSource(s, i));
      this.obstacles = def.obstacles.map((o) => new BranchObstacle(o));
      this.cistern = new Cistern(def.cistern, def.target);

      this.parcels = [];
      this.particles = [];
      this.floatingTexts = [];
      this.ambientPetals = [];
      for (let i = 0; i < 20; i++) {
        this.ambientPetals.push(new AmbientPetal(def.theme.isSakura));
      }

      this.hideAllOverlays();
      this.ui.hud.classList.remove("hidden");
      this.ui.controlBar.classList.remove("hidden");
      this.syncHUD();

      // Gently introduce a starter droplet after a moment in Level 1
      this.floatingTexts.push(
        new FloatingText(LOGICAL_WIDTH * 0.5, 86, `Level ${def.id}: ${def.name}`, "#ffe394")
      );
    }

    restartLevel() {
      this.startLevel(this.currentLevelIndex);
    }

    togglePause() {
      if (this.state === STATES.PLAYING) {
        this.state = STATES.PAUSED;
        this.keys.clear();
        this.dragState = null;
        this.ui.pauseOverlay.classList.remove("hidden");
      } else if (this.state === STATES.PAUSED) {
        this.state = STATES.PLAYING;
        this.ui.pauseOverlay.classList.add("hidden");
      }
    }

    switchMechanism() {
      if (this.pumps.length <= 1) {
        if (this.sources.length > 1) {
          this.activeSourceIndex = (this.activeSourceIndex + 1) % this.sources.length;
        }
        return;
      }
      this.selectedPumpIndex = (this.selectedPumpIndex + 1) % this.pumps.length;
      this.syncActiveSourceToPump();
      const p = this.pumps[this.selectedPumpIndex];
      this.floatingTexts.push(new FloatingText(p.x, p.y - 52, `Pump ${p.index + 1}`, "#ffe394"));
    }

    syncActiveSourceToPump() {
      const pump = this.pumps[this.selectedPumpIndex];
      if (!pump || this.sources.length === 0) return;
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < this.sources.length; i++) {
        const d = distSq(pump.x, pump.y, this.sources[i].x, this.sources[i].y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      this.activeSourceIndex = bestIdx;
    }

    rotateSelectedPump(delta) {
      const pump = this.pumps[this.selectedPumpIndex];
      if (!pump) return;
      pump.rotateBy(delta);
      this.audio.playPumpRotate();
    }

    releaseWater() {
      this.releaseWaterFromSource(this.activeSourceIndex);
    }

    releaseWaterFromSource(sourceIdx) {
      const source = this.sources[sourceIdx];
      if (!source || !source.canRelease()) return;
      if (this.parcels.length >= 24) {
        this.floatingTexts.push(new FloatingText(source.x, source.y - 24, "Channel full!", "#ffd37a"));
        return;
      }

      const dir = source.vx >= 0 ? 1 : -1;
      const spawnX = source.x + dir * 20;
      const spawnY = source.y + 8;
      this.parcels.push(new WaterParcel(spawnX, spawnY, source.vx, source.vy));
      source.cooldown = 0.35;
      this.releasedCount++;
      this.audio.playWaterRelease();
      this.spawnSplash(spawnX, spawnY, "#74d8ff", 6);
    }

    spawnSplash(x, y, color, count = 10) {
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 45 + Math.random() * 145;
        this.particles.push(
          new Particle(x, y, Math.cos(ang) * spd, Math.sin(ang) * spd - 40, 2.5 + Math.random() * 2.5, color, 0.45 + Math.random() * 0.35)
        );
      }
    }

    triggerVictory() {
      const efficiency = this.releasedCount > 0
        ? Math.min(100, Math.round((this.cistern.collected / this.releasedCount) * 100))
        : 100;
      const timeBonus = Math.round(this.timeLeft * 8);
      const effBonus = Math.round(efficiency * 4);
      const totalScore = this.score + timeBonus + effBonus;
      this.score = totalScore;

      if (totalScore > this.bestScores[this.currentLevelIndex]) {
        this.bestScores[this.currentLevelIndex] = totalScore;
        this.saveProgress();
      }

      this.audio.playVictory();
      this.keys.clear();
      this.dragState = null;

      if (this.currentLevelIndex === LEVELS.length - 1) {
        this.state = STATES.FINAL_VICTORY;
        document.getElementById("finalScore").textContent = totalScore;
        document.getElementById("finalTime").textContent = formatTime(this.timeLeft);
        document.getElementById("finalEfficiency").textContent = `${efficiency}%`;
        this.ui.finalVictoryOverlay.classList.remove("hidden");
      } else {
        this.state = STATES.VICTORY;
        document.getElementById("vicScore").textContent = totalScore;
        document.getElementById("vicTime").textContent = formatTime(this.timeLeft);
        document.getElementById("vicEfficiency").textContent = `${efficiency}%`;
        this.ui.victoryOverlay.classList.remove("hidden");
      }
    }

    triggerGameOver(reason) {
      this.state = STATES.GAME_OVER;
      this.keys.clear();
      this.dragState = null;
      this.audio.playGameOver();

      document.getElementById("failReason").textContent = reason;
      document.getElementById("failCollected").textContent = `${this.cistern.collected} / ${this.cistern.target}`;
      document.getElementById("failScore").textContent = this.score;
      this.ui.gameOverOverlay.classList.remove("hidden");
    }

    syncHUD() {
      if (!this.levelData || !this.cistern) return;
      this.ui.hudLevel.textContent = `${this.levelData.id} · ${this.levelData.name}`;
      this.ui.hudCollected.textContent = this.cistern.collected;
      this.ui.hudTarget.textContent = this.cistern.target;
      this.ui.hudTimer.textContent = formatTime(this.timeLeft);
      this.ui.hudScore.textContent = this.score;

      if (this.timeLeft <= 20) {
        this.ui.timerPill.classList.add("warning");
      } else {
        this.ui.timerPill.classList.remove("warning");
      }
    }

    // =========================================================================
    // UPDATE & PHYSICS LOOP
    // =========================================================================
    loop(now) {
      const dt = Math.min(MAX_DT, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;

      if (this.state === STATES.MENU) {
        this.time += dt;
        for (const p of this.ambientPetals) p.update(dt, this.time);
        this.renderMenuBackdrop();
      } else if (this.state === STATES.PLAYING) {
        this.updatePlaying(dt);
        this.render();
      } else {
        // Paused / Victory / Game Over still render the scene cleanly underneath
        this.render();
      }

      requestAnimationFrame((ts) => this.loop(ts));
    }

    updatePlaying(dt) {
      this.time += dt;
      this.timeLeft -= dt;

      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.syncHUD();
        this.triggerGameOver("Time expired before the target cistern could be filled.");
        return;
      }

      // Continuous keyboard movement & rotation for selected pump
      const pump = this.pumps[this.selectedPumpIndex];
      if (pump) {
        const rotSpeed = 1.65;
        const moveSpeed = 230;
        if (this.keys.has("a")) {
          pump.rotateBy(-rotSpeed * dt);
          this.audio.playPumpRotate();
        }
        if (this.keys.has("d")) {
          pump.rotateBy(rotSpeed * dt);
          this.audio.playPumpRotate();
        }
        let mx = 0;
        let my = 0;
        if (this.keys.has("ArrowLeft")) mx -= 1;
        if (this.keys.has("ArrowRight")) mx += 1;
        if (this.keys.has("ArrowUp")) my -= 1;
        if (this.keys.has("ArrowDown")) my += 1;
        if (mx !== 0 || my !== 0) {
          pump.moveBy(mx * moveSpeed * dt, my * moveSpeed * dt);
        }
      }

      // Update mechanisms & scenery
      for (const p of this.pumps) p.update(dt);
      for (const b of this.bumpers) b.update(dt);
      for (const s of this.sources) s.update(dt);
      for (const o of this.obstacles) o.update(dt, this.time);
      this.cistern.update(dt);
      for (const pt of this.ambientPetals) pt.update(dt, this.time);

      // Sub-stepped water parcel physics
      const subDt = dt / PHYSICS_SUBSTEPS;
      for (let step = 0; step < PHYSICS_SUBSTEPS; step++) {
        this.stepPhysics(subDt);
      }

      // Record trails & clean up dead parcels
      for (const parcel of this.parcels) {
        parcel.age += dt;
        parcel.recordTrail();
      }
      this.parcels = this.parcels.filter((p) => p.alive);

      // Update particles & floating texts
      for (const pt of this.particles) pt.update(dt);
      this.particles = this.particles.filter((p) => p.life > 0);

      for (const ft of this.floatingTexts) ft.update(dt);
      this.floatingTexts = this.floatingTexts.filter((f) => f.life > 0);

      this.syncHUD();

      if (this.cistern.collected >= this.cistern.target) {
        this.triggerVictory();
      }
    }

    stepPhysics(dt) {
      for (const parcel of this.parcels) {
        if (!parcel.alive) continue;

        if (parcel.cisternRejectCooldown > 0) {
          parcel.cisternRejectCooldown -= dt;
        }

        // If parcel is currently riding inside an Archimedes screw-pump
        if (parcel.capturedBy) {
          const pump = parcel.capturedBy;
          parcel.captureProgress += dt / 0.44;
          const intake = pump.getIntakePos();
          const spout = pump.getSpoutPos();

          if (parcel.captureProgress >= 1) {
            const dir = pump.getDir();
            parcel.x = spout.x + dir.x * 6;
            parcel.y = spout.y + dir.y * 6;
            parcel.vx = dir.x * pump.launchSpeed;
            parcel.vy = dir.y * pump.launchSpeed;
            parcel.capturedBy = null;
            parcel.stallTimer = 0;
            this.spawnSplash(spout.x, spout.y, "#9cf0ff", 6);
          } else {
            // Spiral wiggle while rising through the screw
            const dir = pump.getDir();
            const perpX = -dir.y;
            const perpY = dir.x;
            const spiral = Math.sin(parcel.captureProgress * Math.PI * 6) * 5;
            parcel.x = lerp(intake.x, spout.x, parcel.captureProgress) + perpX * spiral;
            parcel.y = lerp(intake.y, spout.y, parcel.captureProgress) + perpY * spiral;
          }
          continue;
        }

        // Apply gravity
        parcel.vy += GRAVITY * dt;

        // Clamp max speed so nothing tunnels
        const speedSq = parcel.vx * parcel.vx + parcel.vy * parcel.vy;
        if (speedSq > 1100 * 1100) {
          const s = 1100 / Math.sqrt(speedSq);
          parcel.vx *= s;
          parcel.vy *= s;
        }

        parcel.x += parcel.vx * dt;
        parcel.y += parcel.vy * dt;

        // Check capture by any screw-pump intake
        for (const pump of this.pumps) {
          const intake = pump.getIntakePos();
          const d2 = distSq(parcel.x, parcel.y, intake.x, intake.y);
          if (d2 <= 32 * 32) {
            parcel.capturedBy = pump;
            parcel.captureProgress = 0;
            parcel.vx = 0;
            parcel.vy = 0;
            parcel.stallTimer = 0;
            break;
          } else if (d2 <= 48 * 48) {
            // Gentle intake suction
            const d = Math.max(1, Math.sqrt(d2));
            parcel.vx += ((intake.x - parcel.x) / d) * 340 * dt;
            parcel.vy += ((intake.y - parcel.y) / d) * 340 * dt;
          }
        }
        if (parcel.capturedBy) continue;

        // Arena side walls keep parcels inside playfield
        if (parcel.x - parcel.radius < 12) {
          parcel.x = 12 + parcel.radius;
          parcel.vx = Math.abs(parcel.vx) * 0.7;
        } else if (parcel.x + parcel.radius > LOGICAL_WIDTH - 12) {
          parcel.x = LOGICAL_WIDTH - 12 - parcel.radius;
          parcel.vx = -Math.abs(parcel.vx) * 0.7;
        }
        if (parcel.y - parcel.radius < 12) {
          parcel.y = 12 + parcel.radius;
          parcel.vy = Math.abs(parcel.vy) * 0.7;
        }

        // Fall off bottom -> evaporate cleanly
        if (parcel.y > LOGICAL_HEIGHT + 30) {
          parcel.alive = false;
          this.spawnSplash(parcel.x, LOGICAL_HEIGHT - 6, "#56ccf2", 6);
          continue;
        }

        // Collide with wooden platforms & water channels
        for (const plat of this.platforms) {
          const hit = resolveCircleOBB(
            parcel.x,
            parcel.y,
            parcel.radius,
            plat.x,
            plat.y,
            plat.width,
            plat.height,
            plat.angle
          );
          if (hit) {
            parcel.x += hit.nx * hit.penetration;
            parcel.y += hit.ny * hit.penetration;
            const vn = parcel.vx * hit.nx + parcel.vy * hit.ny;
            if (vn < 0) {
              parcel.vx -= (1 + plat.restitution) * vn * hit.nx;
              parcel.vy -= (1 + plat.restitution) * vn * hit.ny;
            }
            if (plat.isChannel && hit.ny < -0.4) {
              // Gentle downstream push along channel
              parcel.vx = lerp(parcel.vx, plat.flowX * 2.1, dt * 4.5);
            }
          }
        }

        // Collide with angled stone bumper walls (grants indirect-rebound charge!)
        for (const bumper of this.bumpers) {
          const hit = resolveCircleOBB(
            parcel.x,
            parcel.y,
            parcel.radius,
            bumper.x,
            bumper.y,
            bumper.length,
            bumper.thickness,
            bumper.angle
          );
          if (hit) {
            parcel.x += hit.nx * hit.penetration;
            parcel.y += hit.ny * hit.penetration;
            const vn = parcel.vx * hit.nx + parcel.vy * hit.ny;
            if (vn < 0) {
              parcel.vx -= (1 + bumper.restitution) * vn * hit.nx;
              parcel.vy -= (1 + bumper.restitution) * vn * hit.ny;

              // Ensure lively bounce speed so parcels never stick to a bumper
              const postSpeed = Math.hypot(parcel.vx, parcel.vy);
              if (postSpeed < 220) {
                parcel.vx += hit.nx * 140;
                parcel.vy += hit.ny * 140;
              }

              if (parcel.lastBumperId !== bumper.id || this.time - parcel.lastBounceTime > 0.08) {
                parcel.bumperBounces++;
                parcel.lastBumperId = bumper.id;
                parcel.lastBounceTime = this.time;
                bumper.flash = 1;
                this.audio.playBounce(parcel.bumperBounces);
                this.spawnSplash(parcel.x, parcel.y, "#ffe082", 8);
              }
            }
          }
        }

        // Collide with branch knot / moving branch obstacles
        for (const obs of this.obstacles) {
          const hit = obs.checkCollision(parcel);
          if (hit) {
            parcel.alive = false;
            this.audio.playKnotHit();
            this.spawnSplash(parcel.x, parcel.y, "#e06358", 12);
            this.floatingTexts.push(new FloatingText(parcel.x, parcel.y - 14, "Branch Knot!", "#ff8e83"));
            break;
          }
        }
        if (!parcel.alive) continue;

        // Check Cistern collection / direct-entry rejection
        const cisRes = this.cistern.checkParcel(parcel);
        if (cisRes === "COLLECT" && this.cistern.collected < this.cistern.target) {
          parcel.alive = false;
          this.cistern.collected++;
          this.cistern.pulse = 1;
          const bankBonus = (parcel.bumperBounces - 1) * 50;
          const pts = 100 + bankBonus;
          this.score += pts;
          this.audio.playCollect();
          this.spawnSplash(this.cistern.x, this.cistern.y - 20, "#7ee8fa", 16);
          this.spawnSplash(this.cistern.x, this.cistern.y - 20, "#ffe082", 10);
          this.floatingTexts.push(
            new FloatingText(
              this.cistern.x,
              this.cistern.y - 46,
              bankBonus > 0 ? `+${pts} Bank!` : `+${pts}`,
              "#7ee8fa"
            )
          );
          continue;
        } else if (cisRes === "REJECT") {
          parcel.cisternRejectCooldown = 0.35;
          parcel.vy = -260;
          parcel.vx = parcel.x < this.cistern.x ? -160 : 160;
          this.audio.playReject();
          this.spawnSplash(parcel.x, parcel.y, "#ffab73", 8);
          this.floatingTexts.push(
            new FloatingText(this.cistern.x, this.cistern.y - 54, "Bounce off stone wall first!", "#ffd37a")
          );
        } else if (cisRes && cisRes.hit) {
          const h = cisRes.hit;
          parcel.x += h.nx * h.penetration;
          parcel.y += h.ny * h.penetration;
          const vn = parcel.vx * h.nx + parcel.vy * h.ny;
          if (vn < 0) {
            parcel.vx -= 1.55 * vn * h.nx;
            parcel.vy -= 1.55 * vn * h.ny;
          }
        }

        // Anti-stuck safeguard: if stationary outside a pump/channel for too long, dissolve cleanly
        const curSpeed = Math.hypot(parcel.vx, parcel.vy);
        if (curSpeed < 16) {
          parcel.stallTimer += dt;
          if (parcel.stallTimer > 2.2) {
            parcel.alive = false;
            this.spawnSplash(parcel.x, parcel.y, "#74d8ff", 5);
          }
        } else {
          parcel.stallTimer = 0;
        }
      }
    }

    // =========================================================================
    // RENDERING
    // =========================================================================
    renderMenuBackdrop() {
      const ctx = this.ctx;
      const theme = LEVELS[0].theme;
      this.drawBackground(ctx, theme);
      for (const tree of LEVELS[0].bonsaiTrees) {
        this.drawBonsaiTree(ctx, tree.x, tree.y, tree.scale, tree.foliage, this.time);
      }
      for (const pt of this.ambientPetals) pt.draw(ctx);
    }

    render() {
      const ctx = this.ctx;
      if (!this.levelData) return;

      this.drawBackground(ctx, this.levelData.theme);

      // Decorative bonsai trees in background
      for (const tree of this.levelData.bonsaiTrees) {
        this.drawBonsaiTree(ctx, tree.x, tree.y, tree.scale, tree.foliage, this.time);
      }

      // Ambient drifting leaves / sakura petals
      for (const pt of this.ambientPetals) pt.draw(ctx);

      // Wooden platforms & water channels
      for (const plat of this.platforms) plat.draw(ctx, this.time);

      // Water sources
      for (let i = 0; i < this.sources.length; i++) {
        this.sources[i].draw(ctx, i === this.activeSourceIndex);
      }

      // Angled stone bumper walls
      for (const b of this.bumpers) b.draw(ctx);

      // Branch obstacles
      for (const o of this.obstacles) o.draw(ctx, this.time);

      // Target cistern
      this.cistern.draw(ctx);

      // Screw-pumps
      for (let i = 0; i < this.pumps.length; i++) {
        this.pumps[i].draw(ctx, i === this.selectedPumpIndex);
      }

      // Water parcels
      for (const parcel of this.parcels) parcel.draw(ctx);

      // Splash particles & floating texts
      for (const pt of this.particles) pt.draw(ctx);
      for (const ft of this.floatingTexts) ft.draw(ctx);
    }

    drawBackground(ctx, theme) {
      const sky = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
      sky.addColorStop(0, theme.skyTop);
      sky.addColorStop(0.55, theme.skyMid);
      sky.addColorStop(1, theme.skyBot);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Rising sun / moon disc
      ctx.save();
      ctx.fillStyle = theme.sunColor;
      ctx.beginPath();
      ctx.arc(theme.sunPos.x, theme.sunPos.y, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
      ctx.beginPath();
      ctx.arc(theme.sunPos.x, theme.sunPos.y, 78, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Misty layered mountains
      ctx.fillStyle = "rgba(18, 30, 26, 0.35)";
      ctx.beginPath();
      ctx.moveTo(0, 520);
      ctx.lineTo(190, 390);
      ctx.lineTo(420, 480);
      ctx.lineTo(680, 355);
      ctx.lineTo(950, 465);
      ctx.lineTo(1170, 385);
      ctx.lineTo(LOGICAL_WIDTH, 450);
      ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.lineTo(0, LOGICAL_HEIGHT);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "rgba(14, 24, 20, 0.55)";
      ctx.beginPath();
      ctx.moveTo(0, 590);
      ctx.lineTo(260, 515);
      ctx.lineTo(540, 585);
      ctx.lineTo(840, 500);
      ctx.lineTo(1120, 565);
      ctx.lineTo(LOGICAL_WIDTH, 530);
      ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.lineTo(0, LOGICAL_HEIGHT);
      ctx.closePath();
      ctx.fill();

      // Subtle garden floor terrace border
      ctx.fillStyle = "rgba(18, 28, 22, 0.7)";
      ctx.fillRect(0, LOGICAL_HEIGHT - 32, LOGICAL_WIDTH, 32);
    }

    drawBonsaiTree(ctx, x, y, scale, foliageColor, t) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);

      // Ceramic bonsai pot
      ctx.fillStyle = "#36454f";
      ctx.strokeStyle = "#1c2429";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-48, 0);
      ctx.lineTo(48, 0);
      ctx.lineTo(40, 24);
      ctx.lineTo(-40, 24);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Pot rim
      ctx.fillStyle = "#4d5f6b";
      ctx.fillRect(-52, -5, 104, 7);

      // Gnarled trunk & branches
      ctx.strokeStyle = "#4b3222";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.bezierCurveTo(-18, -32, 22, -52, -4, -84);
      ctx.stroke();

      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(-6, -48);
      ctx.quadraticCurveTo(-36, -62, -48, -74);
      ctx.moveTo(4, -64);
      ctx.quadraticCurveTo(36, -72, 46, -86);
      ctx.stroke();

      // Swaying foliage cloud pads
      const sway = Math.sin(t * 1.1 + x * 0.01) * 2.2;
      const pads = [
        { px: -48 + sway, py: -78, rx: 32, ry: 14 },
        { px: 46 + sway, py: -90, rx: 30, ry: 13 },
        { px: -4 + sway, py: -100, rx: 38, ry: 16 }
      ];

      for (const pad of pads) {
        ctx.fillStyle = "rgba(16, 32, 24, 0.4)";
        ctx.beginPath();
        ctx.ellipse(pad.px, pad.py + 5, pad.rx, pad.ry, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = foliageColor;
        ctx.beginPath();
        ctx.ellipse(pad.px, pad.py, pad.rx, pad.ry, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
        ctx.beginPath();
        ctx.ellipse(pad.px - 4, pad.py - 4, pad.rx * 0.65, pad.ry * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  // Boot game once DOM is ready
  window.addEventListener("DOMContentLoaded", () => {
    window.__bonsaiGame = new Game();
  });
})();
