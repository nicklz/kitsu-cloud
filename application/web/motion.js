// Paint the petal sprites once. Animation only composites small cached images.
const tau = Math.PI * 2;
export function petalCount(width, height, quiet) {
  if (width <= 0 || height <= 0) return 0;
  const area = Math.min(width * height, 2300000);
  return Math.min(
    quiet ? 42 : 96,
    Math.max(quiet ? 17 : 31, Math.round(Math.sqrt(area) / (quiet ? 26 : 13))),
  );
}
export function petalPose(p, t, width, height, scrollWind) {
  const fall = height + 96;
  const y = ((p.y * fall + t * p.speed * (0.75 + p.z * 0.45)) % fall) - 48;
  const drift =
    t * p.wind +
    scrollWind * (6 + 12 * p.z) +
    Math.sin(t * 0.51 + p.phase) * p.wave;
  const x =
    ((((p.x * (width + 140) + drift) % (width + 140)) + (width + 140)) %
      (width + 140)) -
    70;
  return {
    x,
    y,
    angle: p.phase + t * p.spin + Math.sin(t * 0.7 + p.phase) * 0.5,
    fold: 0.18 + 0.82 * Math.abs(Math.cos(p.phase * 0.7 + t * p.flip)),
    size: p.size * (0.72 + p.z * 0.55),
    light: 0.68 + 0.22 * Math.cos(t * p.flip + p.phase),
  };
}
const shades = [
  ["#fff0e7", "#eeb9b9", "#b86677"],
  ["#fce6dc", "#e6abba", "#be697b"],
  ["#fff2e7", "#efc7bd", "#ce888a"],
  ["#f5dcd8", "#d99eae", "#a66274"],
];
function sprites() {
  return shades.map(([lit, mid, edge]) => {
    const tile = document.createElement("canvas");
    tile.width = 60;
    tile.height = 68;
    const g = tile.getContext("2d");
    g.translate(30, 35);
    g.rotate(-0.12);
    const fill = g.createLinearGradient(-12, -23, 16, 24);
    fill.addColorStop(0, lit);
    fill.addColorStop(0.5, mid);
    fill.addColorStop(1, edge);
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, 28);
    g.bezierCurveTo(-7, 18, -25, 4, -22, -11);
    g.bezierCurveTo(-21, -22, -9, -27, -3, -19);
    g.quadraticCurveTo(-1, -16, 0, -13);
    g.bezierCurveTo(6, -23, 17, -27, 22, -15);
    g.bezierCurveTo(30, 2, 12, 21, 0, 28);
    g.fill();
    g.strokeStyle = "rgba(133,69,82,.35)";
    g.lineWidth = 0.95;
    g.beginPath();
    g.moveTo(0, 26);
    g.bezierCurveTo(4, 15, 3, 2, 8, -13);
    g.moveTo(-1, 23);
    g.quadraticCurveTo(-5, 8, -14, -5);
    g.stroke();
    g.strokeStyle = "rgba(255,253,238,.58)";
    g.beginPath();
    g.moveTo(-17, -12);
    g.quadraticCurveTo(-12, -22, -7, -19);
    g.stroke();
    return tile;
  });
}
function spawn() {
  const rand = Math.random;
  return {
    x: rand(),
    y: rand(),
    z: rand(),
    phase: rand() * tau,
    size: (7 + rand() * 13) * 1.2,
    speed: 13 + rand() * 24,
    wind: 3 + rand() * 15,
    wave: 10 + rand() * 38,
    spin: (rand() - 0.5) * 1.45,
    flip: 0.45 + rand() * 0.75,
    sprite: Math.floor(rand() * shades.length),
  };
}
const storeKey = "liz.studio.motion";
export function mountMotion() {
  const canvas = document.querySelector("#sakura"),
    button = document.querySelector("#motionSwitch"),
    progress = document.querySelector("#scrollInk");
  if (!canvas || !button) return;
  const g = canvas.getContext("2d");
  if (!g) {
    button.hidden = true;
    return;
  }
  const preference = matchMedia("(prefers-reduced-motion: reduce)"),
    quiet = ["editor", "booking", "system"].includes(
      document.body.dataset.studio,
    );
  const picture = document.querySelector(".hero-img"),
    atlas = sprites();
  let paused = false;
  try {
    paused = localStorage.getItem(storeKey) === "paused";
  } catch {}
  let width = 0,
    height = 0,
    ratio = 1,
    petals = [],
    frame = 0,
    last = 0,
    clock = 0,
    wind = 0,
    scrollTop = scrollY,
    scrollDirty = true;
  const enabled = () =>
    !paused &&
    !preference.matches &&
    !document.body.classList.contains("embed");
  function fit() {
    width = window.innerWidth;
    height = window.innerHeight;
    ratio = Math.min(devicePixelRatio || 1, 1.7);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const wanted = petalCount(width, height, quiet);
    while (petals.length < wanted) petals.push(spawn());
    petals.length = wanted;
    scrollDirty = true;
  }
  function scrollDecor() {
    const next = scrollY,
      extent = document.documentElement.scrollHeight - height;
    wind = Math.max(-2, Math.min(2, wind + (next - scrollTop) * 0.004));
    scrollTop = next;
    progress?.style.setProperty(
      "--read",
      extent > 0 ? String(Math.min(1, Math.max(0, next / extent))) : "0",
    );
    picture?.style.setProperty(
      "--drift",
      enabled() ? Math.min(next * 0.065, 12) + "px" : "0px",
    );
    scrollDirty = false;
  }
  function ribbons(t) {
    for (let i = 0; i < 4; i++) {
      const left = i % 2 === 0,
        offset = (i >> 1) * 0.5,
        phase = t * 0.1 + i * 0.8 + scrollTop * 0.0004;
      const center = (0.22 + offset) * height + Math.sin(phase) * 32,
        reach = Math.min(width * 0.13, 145);
      g.save();
      g.translate(left ? 0 : width, center);
      g.scale(left ? 1 : -1, 1);
      g.strokeStyle = i % 2 ? "#aa6875" : "#a8a98a";
      g.lineWidth = i < 2 ? 1 : 0.7;
      g.globalAlpha = quiet ? 0.1 : 0.19;
      g.beginPath();
      g.moveTo(-18, 62);
      g.bezierCurveTo(
        reach * 0.55,
        45,
        reach * 0.89,
        -32 + Math.sin(phase) * 15,
        reach * 0.48,
        -39,
      );
      g.bezierCurveTo(reach * 0.17, -48, reach * 0.2, 17, reach * 0.65, 4);
      g.bezierCurveTo(
        reach * 0.86,
        -4,
        reach * 1.1,
        -29,
        reach * 1.18,
        -49 + Math.cos(phase) * 9,
      );
      g.stroke();
      g.globalAlpha *= 0.58;
      g.setLineDash([2, 9]);
      g.lineDashOffset = -t * 0.8;
      g.beginPath();
      g.moveTo(-15, 70);
      g.quadraticCurveTo(reach * 0.75, 52, reach * 1.02, -22);
      g.stroke();
      g.restore();
    }
  }
  function paint(stamp) {
    frame = 0;
    if (!enabled() || document.hidden) return;
    if (scrollDirty) scrollDecor();
    if (!last || stamp - last >= 32) {
      const dt = last ? Math.min((stamp - last) / 1000, 0.09) : 0;
      last = stamp;
      clock += dt;
      wind *= 0.93;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, width, height);
      ribbons(clock);
      for (const p of petals) {
        const pose = petalPose(p, clock, width, height, wind);
        const margin = Math.min(pose.x, width - pose.x) / width;
        const alpha = margin < 0.18 ? 0.59 : quiet ? 0.12 : 0.33;
        g.save();
        g.translate(pose.x, pose.y);
        g.rotate(pose.angle);
        g.scale(pose.fold, 1);
        g.globalAlpha = alpha * pose.light;
        g.drawImage(
          atlas[p.sprite],
          -pose.size * 0.43,
          -pose.size * 0.5,
          pose.size * 0.86,
          pose.size,
        );
        g.restore();
      }
    }
    frame = requestAnimationFrame(paint);
  }
  function sync() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    const active = enabled();
    document.documentElement.classList.toggle("studio-motion", active);
    button.hidden = document.body.classList.contains("embed");
    button.disabled = preference.matches;
    button.textContent = preference.matches
      ? "Reduced motion"
      : active
        ? "Pause petals"
        : "Play petals";
    button.setAttribute("aria-pressed", String(active));
    canvas.hidden = !active;
    scrollDecor();
    if (active && !document.hidden) frame = requestAnimationFrame(paint);
  }
  button.onclick = () => {
    paused = !paused;
    try {
      localStorage.setItem(storeKey, paused ? "paused" : "playing");
    } catch {}
    sync();
  };
  window.addEventListener(
    "scroll",
    () => {
      scrollDirty = true;
      if (!enabled()) scrollDecor();
    },
    { passive: true },
  );
  window.addEventListener("resize", fit, { passive: true });
  document.addEventListener("visibilitychange", sync);
  preference.addEventListener?.("change", sync);
  const observer =
    "IntersectionObserver" in window
      ? new IntersectionObserver(
          (entries) => {
            for (const e of entries)
              if (e.isIntersecting) {
                e.target.classList.add("in-view");
                observer.unobserve(e.target);
              }
          },
          { threshold: 0.1 },
        )
      : null;
  for (const section of document.querySelectorAll(
    ".edition-card,.bio-spread,.botanical-folio,.art-copy",
  ))
    observer?.observe(section);
  fit();
  sync();
}
