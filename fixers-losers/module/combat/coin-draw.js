/**
 * Вытаскивание монеты: подсветка бегает по линиям и замедляется на выпавшей, та вылетает в центр,
 * затем показывается разбитая. Пока идёт анимация, результат скрыт атрибутом data-roll на окне
 * (само окно при перерисовке остаётся, меняется только содержимое, поэтому элементы ищутся заново).
 */
let run = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function animateDraw(el, drawn, broken) {
  const id = ++run;
  const alive = () => id === run && el.isConnected;
  const coin = (coinId) => el.querySelector(`.fl-cl-line [data-id="${coinId}"]`);
  const slot = (name) => el.querySelector(`[data-result="${name}"] .fl-cl-coin`);
  const flash = (node, color) => node?.animate([
    { transform: "scale(2)", filter: `brightness(2.5) drop-shadow(0 0 14px ${color})` },
    { transform: "scale(1)", filter: `brightness(1) drop-shadow(0 0 3px ${color})` }
  ], { duration: 520, easing: "ease-out" });
  document.querySelectorAll(".fl-coin-draw").forEach((node) => node.remove());

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    delete el.dataset.roll;
    return;
  }
  el.dataset.roll = "spin";

  // Перебор монет: последний шаг всегда на выпавшей
  const bag = [...el.querySelectorAll(".fl-cl-line [data-id]:not(.broken)")].map((button) => button.dataset.id);
  const end = bag.indexOf(drawn);
  if (end >= 0) {
    const steps = 14;
    for (let step = 0; step < steps && alive(); step++) {
      const index = (((end - (steps - 1 - step)) % bag.length) + bag.length) % bag.length;
      el.querySelector(".fl-cl-line .picking")?.classList.remove("picking");
      coin(bag[index])?.classList.add("picking");
      await sleep(45 + 200 * (step / steps) ** 3);
    }
    await sleep(220);
  }
  if (!alive()) return;

  // Полёт выпавшей монеты в «Вытащена»
  const source = coin(drawn);
  const target = slot("drawn");
  if (source && target) {
    const from = source.getBoundingClientRect();
    const to = (target.querySelector("img") ?? target).getBoundingClientRect();
    const ghost = document.createElement("img");
    ghost.src = source.querySelector("img").src;
    ghost.className = "fl-coin-fx fl-coin-draw";
    Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    document.body.appendChild(ghost);
    const dx = to.left + to.width / 2 - from.left - from.width / 2;
    const dy = to.top + to.height / 2 - from.top - from.height / 2;
    await ghost.animate([
      { transform: "none" },
      { transform: `translate(${dx / 2}px, ${dy / 2 - 45}px) scale(2.4) rotateY(540deg)`, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width}) rotateY(1080deg)` }
    ], { duration: 650, easing: "ease-in-out", fill: "forwards" }).finished.catch(() => {});
    ghost.remove();
  }
  if (!alive()) return;
  el.querySelector(".fl-cl-line .picking")?.classList.remove("picking");
  el.dataset.roll = "drawn";
  flash(slot("drawn"), "#ffd34d");

  await sleep(350);
  if (!alive()) return;
  delete el.dataset.roll;
  flash(slot("broken"), "#ff3b25");
  flash(coin(broken), "#ff3b25");
}
