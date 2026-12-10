/*!
 * Starfield adapted from NexusUI's "Interactive Starfield Hero" React component
 * (https://21st.dev/@support_596fe4b8/components/starfield-hero), licensed
 * under the MIT License:
 *
 * Copyright (c) 2026 NexusUI
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/**
 * A canvas starfield whose stars wander in small loops around their place,
 * are pushed away from the pointer, stretch into glowing dashes along their
 * motion, and spring back.
 *
 * The website build preserves this `/*!` license comment in the emitted script.
 */

type Rgb = [number, number, number];

interface Star {
  /** Resting position in CSS pixels. */
  ox: number;
  oy: number;
  x: number;
  y: number;
  /** Velocity in CSS pixels per frame. */
  vx: number;
  vy: number;
  /** Base radius in CSS pixels. */
  r: number;
  /** Base opacity. */
  alpha: number;
  twinklePhase: number;
  /** Rotation while the star is slow. */
  rot: number;
  /** Radius in CSS pixels of the loop the resting position wanders along. */
  driftRadius: number;
  /** Angular speed of the wander in radians per second. */
  driftRate: number;
  driftPhase: number;
}

export interface StarfieldSettings {
  particleCount: number;
  /** Distance in CSS pixels within which the pointer pushes stars. */
  interactionRadius: number;
  /** Star colour at rest, as a hex colour. */
  particleColor: string;
  /** Star colour at full activation, as a hex colour. */
  activeColor: string;
  /** How fast stars return to their place, from 0.1 (slow) to 1 (snappy). */
  speed: number;
}

export const DEFAULT_STARFIELD: StarfieldSettings = {
  particleCount: 300,
  interactionRadius: 190,
  particleColor: '#ff45a3',
  activeColor: '#ffffff',
  speed: 0.4,
};

const MAX_DPR = 2;
/** Extra length in CSS pixels of a star at full activation. */
const MAX_STRETCH = 26;
/** Push per frame at full activation. */
const REPULSE_STRENGTH = 2.6;
/** Pointer influence gained per frame while the pointer is over the host, and lost per frame after it leaves. */
const INFLUENCE_GAIN = 0.06;
const INFLUENCE_LOSS = 0.03;
/** Speed in CSS pixels per frame above which a star points along its motion. */
const ALIGN_SPEED = 0.3;
const TWINKLE_RATE = 1.4;
/** Range in CSS pixels of the loop each star wanders along while at rest. */
const DRIFT_RADIUS = { min: 6, max: 22 };
/** Range in radians per second of the wander speed. */
const DRIFT_RATE = { min: 0.25, max: 0.65 };

function hexToRgb(hex: string): Rgb {
  const value = hex.replace('#', '');
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

function mixRgb(from: Rgb, to: Rgb, amount: number): string {
  const channel = (index: 0 | 1 | 2) =>
    Math.round(from[index] + (to[index] - from[index]) * amount);
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

function seedStars(count: number, width: number, height: number): Star[] {
  return Array.from({ length: count }, () => {
    const ox = Math.random() * width;
    const oy = Math.random() * height;
    return {
      ox,
      oy,
      x: ox,
      y: oy,
      vx: 0,
      vy: 0,
      r: 0.8 + Math.random() * 1.4,
      alpha: 0.12 + Math.random() * 0.55,
      twinklePhase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      driftRadius: DRIFT_RADIUS.min + Math.random() * (DRIFT_RADIUS.max - DRIFT_RADIUS.min),
      driftRate:
        (DRIFT_RATE.min + Math.random() * (DRIFT_RATE.max - DRIFT_RATE.min)) *
        (Math.random() < 0.5 ? -1 : 1),
      driftPhase: Math.random() * Math.PI * 2,
    };
  });
}

/** Adds a pill of `width` by `height` centred on the origin to the current path. */
function pillPath(context: CanvasRenderingContext2D, width: number, height: number): void {
  const hw = width / 2;
  const hh = height / 2;
  const corner = Math.min(hw, hh);
  context.beginPath();
  context.moveTo(-hw + corner, -hh);
  context.lineTo(hw - corner, -hh);
  context.quadraticCurveTo(hw, -hh, hw, -hh + corner);
  context.lineTo(hw, hh - corner);
  context.quadraticCurveTo(hw, hh, hw - corner, hh);
  context.lineTo(-hw + corner, hh);
  context.quadraticCurveTo(-hw, hh, -hw, hh - corner);
  context.lineTo(-hw, -hh + corner);
  context.quadraticCurveTo(-hw, -hh, -hw + corner, -hh);
  context.closePath();
}

/**
 * Draws the starfield on `canvas` until `signal` aborts. The pointer over
 * `host` pushes stars away. Animation pauses while the canvas is off screen or
 * the tab is hidden. With `prefers-reduced-motion: reduce`, the canvas shows
 * still stars and ignores the pointer.
 */
export function runStarfield({
  canvas,
  host,
  settings,
  signal,
}: {
  canvas: HTMLCanvasElement;
  host: HTMLElement;
  settings: StarfieldSettings;
  signal: AbortSignal;
}): void {
  const context = canvas.getContext('2d');
  if (context === null) {
    return;
  }
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const baseRgb = hexToRgb(settings.particleColor);
  const activeRgb = hexToRgb(settings.activeColor);
  const springK = 0.022 + settings.speed * 0.068;
  const damping = 0.9 - settings.speed * 0.13;
  const radiusSq = settings.interactionRadius * settings.interactionRadius;

  let width = 0;
  let height = 0;
  let stars: Star[] = [];
  let pointer = { x: 0, y: 0, over: false };
  /** Pointer influence from 0 to 1, which fades in and out as the pointer enters and leaves. */
  let influence = 0;
  /**
   * Animation time in seconds from earlier runs. The clock stops while the
   * animation pauses, so wander and twinkle resume where they left off.
   */
  let pausedElapsed = 0;
  /** Start of the current run, from `performance.now()`. */
  let startedAt = performance.now();
  let frame = 0;
  let running = false;
  let onScreen = true;

  const draw = (now: number) => {
    const elapsed = running ? pausedElapsed + (now - startedAt) / 1000 : pausedElapsed;
    context.clearRect(0, 0, width, height);
    influence = pointer.over
      ? Math.min(1, influence + INFLUENCE_GAIN)
      : Math.max(0, influence - INFLUENCE_LOSS);
    for (const star of stars) {
      const dx = star.x - pointer.x;
      const dy = star.y - pointer.y;
      const distanceSq = dx * dx + dy * dy;
      const distance = Math.sqrt(distanceSq);
      const activation =
        influence > 0.01 && distanceSq < radiusSq
          ? (1 - distance / settings.interactionRadius) ** 2 * influence
          : 0;
      if (activation > 0.01 && distance > 0.1) {
        star.vx += (dx / distance) * REPULSE_STRENGTH * activation;
        star.vy += (dy / distance) * REPULSE_STRENGTH * activation;
      }
      // The spring pulls toward a point that circles the resting position, so stars keep moving.
      const driftAngle = elapsed * star.driftRate + star.driftPhase;
      const targetX = star.ox + Math.cos(driftAngle) * star.driftRadius;
      const targetY = star.oy + Math.sin(driftAngle) * star.driftRadius;
      star.vx = (star.vx + (targetX - star.x) * springK) * damping;
      star.vy = (star.vy + (targetY - star.y) * springK) * damping;
      star.x += star.vx;
      star.y += star.vy;

      const twinkle = still ? 0 : Math.sin(elapsed * TWINKLE_RATE + star.twinklePhase) * 0.5 + 0.5;
      const baseAlpha = star.alpha * (0.55 + twinkle * 0.45);
      const color = mixRgb(baseRgb, activeRgb, activation > 0.01 ? activation : 0);
      const speed = Math.hypot(star.vx, star.vy);

      context.save();
      context.translate(star.x, star.y);
      // A moving star points its long axis along its motion.
      context.rotate(speed > ALIGN_SPEED ? Math.atan2(star.vy, star.vx) + Math.PI / 2 : star.rot);
      context.globalAlpha = Math.min(1, baseAlpha + activation * (1 - baseAlpha));
      context.fillStyle = color;
      if (activation > 0.25) {
        context.shadowBlur = 7 + activation * 14;
        context.shadowColor = color;
      }
      pillPath(context, star.r * 2, star.r * 2 + activation * MAX_STRETCH);
      context.fill();
      context.restore();
    }
  };

  const tick = (now: number) => {
    if (!running) {
      return;
    }
    draw(now);
    frame = requestAnimationFrame(tick);
  };

  const sync = () => {
    const next = !still && !signal.aborted && onScreen && !document.hidden;
    if (next === running) {
      return;
    }
    running = next;
    if (running) {
      startedAt = performance.now();
      frame = requestAnimationFrame(tick);
    } else {
      pausedElapsed += (performance.now() - startedAt) / 1000;
      cancelAnimationFrame(frame);
    }
  };

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    width = canvas.offsetWidth;
    height = canvas.offsetHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = seedStars(settings.particleCount, width, height);
    if (!running) {
      draw(performance.now());
    }
  };

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  const intersectionObserver = new IntersectionObserver(
    ([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      sync();
    },
    { threshold: 0.01 },
  );
  intersectionObserver.observe(canvas);
  document.addEventListener('visibilitychange', sync, { signal });

  if (!still) {
    // Pointer events, so a dragged finger pushes the stars as a mouse does.
    host.addEventListener(
      'pointermove',
      (event) => {
        const rect = canvas.getBoundingClientRect();
        pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top, over: true };
      },
      { signal, passive: true },
    );
    const leave = () => {
      pointer = { ...pointer, over: false };
    };
    host.addEventListener('pointerleave', leave, { signal });
    host.addEventListener('pointercancel', leave, { signal });
  }

  signal.addEventListener(
    'abort',
    () => {
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      sync();
    },
    { once: true },
  );

  sync();
}
