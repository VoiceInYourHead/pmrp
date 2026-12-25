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
  const cfg = CONFIG.FIXERSLOSERS;
  const system = item.system ?? {};
  const type = ["slash", "pierce", "blunt"].includes(system.damageType) ? system.damageType : "attack";
  const coins = Object.entries(system.coins ?? {})
    .map(([color, n]) => cfg.coinImg(color).repeat(Math.max(0, Math.floor(Number(n) || 0)))).join("");
  return `<button type="button" class="fl-pick-card t-${type}${chosen ? " chosen" : ""}" data-item="${item.id}">
    ${domIcon(iconOf(item), 54)}
    <span class="fl-pick-info">
      <b>${esc(item.name)}</b>
      <span class="fl-pick-stats">
        <span class="dmg" title="Урон">${Number(system.damage) || 0}${cfg.uiIcon("healthDamage")}</span>
        <span title="Цена в Свете">${Number(system.calculatedCost ?? system.light) || 0}${cfg.uiIcon("light")}</span>
      </span>
      <em>${coins}</em>
    </span>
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
