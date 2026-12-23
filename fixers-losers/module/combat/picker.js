/** Меню выбора атаки для отдельного слота действия (ПКМ по значку слота) */
import { setSlotAttack } from "../token-actions.js";
import { domIcon, iconOf } from "../token-attacks.js";

const esc = (value) => foundry.utils.escapeHTML(String(value ?? ""));
let closer = null;

export function closeAttackPicker() {
  document.querySelector(".fl-pick")?.remove();
  if (closer) {
    window.removeEventListener("pointerdown", closer, { capture: true });
    window.removeEventListener("keydown", closer, { capture: true });
    closer = null;
  }
}

const card = (item, chosen) => {
  const system = item.system ?? {};
  const coins = Object.entries(system.coins ?? {}).filter(([, n]) => Number(n) > 0)
    .map(([color, n]) => `${CONFIG.FIXERSLOSERS.coinImg(color)}×${Number(n)}`).join(" ");
  return `<button type="button" class="fl-pick-card${chosen ? " chosen" : ""}" data-item="${item.id}">
    ${domIcon(iconOf(item), 46)}
    <span><b>${esc(item.name)}</b><small>Урон ${Number(system.damage) || 0} · Свет ${Number(system.calculatedCost ?? system.light) || 0}</small><em>${coins}</em></span>
  </button>`;
};

export function openAttackPicker(token, slot, x, y) {
  closeAttackPicker();
  const attacks = token.actor?.items.filter((i) => i.type === "attack") ?? [];
  const menu = document.createElement("aside");
  menu.className = "fl-pick";
  menu.innerHTML = `<h4>Атака для этого действия</h4>
    ${attacks.map((item) => card(item, slot.pick === item.id)).join("") || "<p>У персонажа нет атак</p>"}
    ${slot.pick ? `<button type="button" class="fl-pick-default" data-item="">Как на токене</button>` : ""}`;
  document.body.appendChild(menu);
  menu.style.left = `${Math.max(8, Math.min(x + 8, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y + 8, window.innerHeight - menu.offsetHeight - 8))}px`;

  menu.addEventListener("click", (event) => {
    const button = event.target.closest("[data-item]");
    if (!button) return;
    closeAttackPicker();
    setSlotAttack(token, slot.id, button.dataset.item || null);
  });
  menu.addEventListener("contextmenu", (event) => event.preventDefault());

  closer = (event) => {
    if (event.type === "keydown" ? event.key !== "Escape" : menu.contains(event.target)) return;
    event.stopPropagation();
    closeAttackPicker();
  };
  window.addEventListener("pointerdown", closer, { capture: true });
  window.addEventListener("keydown", closer, { capture: true });
}
