/**
 * Анимации снаряжения: перелистывание инвентаря, появление и удаление предмета,
 * перелёт между инвентарём и слотами.
 *
 * Лист при каждом изменении перерисовывается целиком, поэтому перед перерисовкой
 * запоминаются места значков (captureEquipment), а после — анимируется разница (animateEquipment).
 * Летают копии значков поверх окна, чтобы их не обрезали полки.
 */

const FLY_MS = 380;
const EASE = "cubic-bezier(.22,.9,.3,1)";

const imagesOf = (root) => [...(root?.querySelectorAll(".fl-inv-item[data-item-id]") ?? [])]
  .map((node) => ({ node, id: node.dataset.itemId, img: node.querySelector("img") }));

/** Вызывать из getData: в этот момент на экране ещё прежний лист */
export function captureEquipment(sheet) {
  const root = sheet.element?.[0];
  const items = new Map();
  for (const { node, id, img } of imagesOf(root)) {
    const rect = img?.getBoundingClientRect();
    // на скрытой вкладке размеры нулевые — анимировать нечего
    if (rect?.width) items.set(id, { rect, src: img.getAttribute("src"), shelf: !!node.closest(".fl-vm-shelf") });
  }
  sheet._vmBefore = items;
}

function ghost(src, rect, frames, options) {
  const el = document.createElement("img");
  el.src = src;
  el.className = "fl-inv-ghost";
  Object.assign(el.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  document.body.appendChild(el);
  const animation = el.animate(frames, { fill: "both", ...options });
  const remove = () => el.remove();
  animation.finished.then(remove, remove);
  setTimeout(remove, (options.duration ?? 0) + 250); // если вкладка в фоне и анимация стоит
  return animation;
}

/** Перелёт из точки или прежнего места на новое; настоящий значок на это время скрыт */
function fly(sheet, id, img, from) {
  const to = img.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const scale = from.width / to.width;
  img.style.visibility = "hidden";
  const flight = { img, to };
  sheet._vmFlying.set(id, flight);
  const animation = ghost(img.getAttribute("src"), to, [
    { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
    { transform: `translate(${dx * 0.35}px, ${dy * 0.35 - 24}px) scale(1.2)`, offset: 0.6 },
    { transform: "none" }
  ], { duration: FLY_MS, easing: EASE });
  flight.animation = animation;
  const land = () => {
    if (sheet._vmFlying.get(id) !== flight) return;
    flight.img.style.visibility = "";
    sheet._vmFlying.delete(id);
    flight.img.animate([{ transform: "scale(1.15, 0.85)" }, { transform: "scale(0.95, 1.05)" }, { transform: "none" }], { duration: 180 });
  };
  animation.finished.then(land, land);
  setTimeout(land, FLY_MS + 250);
}

/** Вызывать после каждой отрисовки листа */
export function animateEquipment(sheet, html) {
  const before = sheet._vmBefore ?? new Map();
  const known = sheet._vmKnown;
  const flip = sheet._vmFlip;
  const drop = Date.now() - (sheet._vmDrop?.time ?? 0) < 3000 ? sheet._vmDrop : null;
  const ids = new Set(sheet.actor.items.filter((i) => i.type === "equipment").map((i) => i.id));
  sheet._vmKnown = ids;
  sheet._vmBefore = sheet._vmDrop = null;
  sheet._vmFlip = false;
  sheet._vmFlying ??= new Map();
  if (!known) return; // первое открытие листа

  // ждём кадр: новый лист должен встать в окно
  requestAnimationFrame(() => {
    const now = imagesOf(html[0]);
    // вкладка скрыта — анимировать нечего (если предметов не осталось, удалённые всё же провожаем)
    if (now.length && !now.some(({ img }) => img?.getBoundingClientRect().width)) return;

    now.forEach(({ node, id, img }, index) => {
      if (!img) return;
      const rect = img.getBoundingClientRect();
      if (!rect.width) return;
      const flying = sheet._vmFlying.get(id);
      if (flying) { // повторная перерисовка во время полёта
        flying.img = img;
        if (Math.abs(flying.to.left - rect.left) > 4 || Math.abs(flying.to.top - rect.top) > 4) {
          // цель сменилась (новый предмет уехал в слот) — летим дальше из прежней точки
          flying.animation.cancel();
          fly(sheet, id, img, flying.to);
        } else img.style.visibility = "hidden";
        return;
      }
      const shelf = !!node.closest(".fl-vm-shelf");
      const old = before.get(id);
      if (drop?.id === id || (!known.has(id) && drop?.id === null)) {
        fly(sheet, id, img, { left: drop.x - rect.width / 2, top: drop.y - rect.height / 2, width: rect.width, height: rect.height });
      } else if (flip && shelf) {
        img.animate([{ transform: "translateX(70px)", opacity: 0 }, { transform: "none", opacity: 1 }],
          { duration: 300, delay: 120 + (index % 3) * 60, easing: EASE, fill: "backwards" });
      } else if (!known.has(id)) {
        img.animate([
          { transform: "scale(0) rotate(-25deg)", opacity: 0, filter: "brightness(3)" },
          { transform: "scale(1.3) rotate(6deg)", opacity: 1, filter: "brightness(1.8)", offset: 0.65 },
          { transform: "none", filter: "none" }
        ], { duration: 450, easing: EASE });
      } else if (old) {
        if (Math.abs(old.rect.left - rect.left) > 4 || Math.abs(old.rect.top - rect.top) > 4) fly(sheet, id, img, old.rect);
      } else {
        img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
      }
    });

    for (const [id, old] of before) {
      if (!ids.has(id)) {
        // удалён: вспыхивает, сжимается и падает
        ghost(old.src, old.rect, [
          { transform: "none", opacity: 1, filter: "none" },
          { transform: "scale(1.25)", opacity: 1, filter: "brightness(2) sepia(1) hue-rotate(-40deg) saturate(5)", offset: 0.3 },
          { transform: "translateY(45px) scale(0.2) rotate(35deg)", opacity: 0, filter: "brightness(0.4)" }
        ], { duration: 500, easing: "ease-in" });
      } else if (flip && old.shelf) {
        ghost(old.src, old.rect, [{ transform: "none", opacity: 1 }, { transform: "translateX(-70px)", opacity: 0 }],
          { duration: 220, easing: "ease-in" });
      }
    }
  });
}
