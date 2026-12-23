/**
 * Анимации монет. Призраки рисуются поверх окон в координатах браузера,
 * поэтому переживают перерисовку окна, из которого пропала монета.
 */
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function ghost(src, rect, clip = "") {
  const img = document.createElement("img");
  img.src = src;
  img.className = "fl-coin-fx";
  Object.assign(img.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, clipPath: clip });
  document.body.appendChild(img);
  return img;
}

function play(el, frames, options) {
  const animation = el.animate(frames, { fill: "forwards", ...options });
  const remove = () => el.remove();
  animation.finished.then(remove, remove);
}

/** Монета появляется: прилетает из from (если задано) или вырастает на месте */
export function popIn(el, from) {
  if (reduced() || !el) return;
  const to = el.getBoundingClientRect();
  const start = from ? `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(1.15)` : "scale(0.2) rotate(-90deg)";
  el.animate([{ transform: start, opacity: 0.4 }, { transform: "scale(1.35)", opacity: 1, offset: 0.8 }, { transform: "none", opacity: 1 }],
    { duration: 380, easing: "ease-out" });
}

/** Монета разбивается: вспышка и две половины разлетаются по зубчатому разлому */
export function shatter(src, rect) {
  if (reduced()) return;
  const halves = [
    ["polygon(0 0, 55% 0, 40% 30%, 60% 52%, 42% 74%, 52% 100%, 0 100%)", -1],
    ["polygon(55% 0, 100% 0, 100% 100%, 52% 100%, 42% 74%, 60% 52%, 40% 30%)", 1]
  ];
  for (const [clip, side] of halves) {
    play(ghost(src, rect, clip), [
      { transform: "none", filter: "brightness(2.4)", opacity: 1 },
      { transform: `translate(${side * 3}px, 0) scale(1.25)`, filter: "brightness(1.8)", opacity: 1, offset: 0.25 },
      { transform: `translate(${side * 22}px, 30px) rotate(${side * 55}deg)`, filter: "brightness(0.8)", opacity: 0 }
    ], { duration: 620, easing: "cubic-bezier(0.3, 0, 0.8, 0.6)" });
  }
}

/** Монета убирается из пула: поднимается, сжимается и тает */
export function vanish(src, rect) {
  if (reduced()) return;
  play(ghost(src, rect), [
    { transform: "none", opacity: 1 },
    { transform: "translateY(-10px) scale(1.2)", opacity: 0.9, offset: 0.3 },
    { transform: "translateY(-24px) scale(0.1) rotate(180deg)", opacity: 0 }
  ], { duration: 420, easing: "ease-in" });
}
