/**
 * Сопротивления урону (рубящий / колющий / дробящий).
 *
 * На листе хранится базовый уровень: system.resistances.<тип>, от -2 до 2.
 * В столкновении и в панели токена показывается уровень с учётом травмы.
 */

const PATH = "systems/fixers-losers/assets";

export const RESIST_HEADER_ICON = `${PATH}/effects/Protection.png`;

const TYPES = [
  { id: "slash", file: "Рубящий", label: "Рубящий" },
  { id: "pierce", file: "Колющий", label: "Колющий" },
  { id: "blunt", file: "Дробящий", label: "Дробящий" }
];

/** От самого слабого к самому сильному */
const LEVELS = {
  "-2": "Уязвим",
  "-1": "Предрасположен",
  "0": "Нейтрален",
  "1": "Устойчив",
  "2": "Невосприимчив"
};

const clampLevel = (value) => Math.max(-2, Math.min(2, Math.trunc(Number(value) || 0)));

/** Каждая травма понижает все сопротивления на 1 */
const traumaPenalty = (actor) => Math.max(0, Math.trunc(Number(actor?.system?.health?.trauma) || 0));

export const baseResistance = (actor, type) => clampLevel(actor?.system?.resistances?.[type]);

export const effectiveResistance = (actor, type) => clampLevel(baseResistance(actor, type) - traumaPenalty(actor));

function view(type, level) {
  const name = LEVELS[level];
  return { level, name, label: type.label, icon: `${PATH}/ui_icons/resist_ui/${type.file}_${name}.png` };
}

/** Подпись «сопротивление цели этому типу урона» для окна столкновения */
export function resistanceTagHtml(actor, damageType, targetName, attackName) {
  const type = TYPES.find((t) => t.id === damageType) ?? TYPES[0];
  if (!actor) return "";
  const { level, name } = view(type, effectiveResistance(actor, type.id));
  const traumas = traumaPenalty(actor);
  const tip = foundry.utils.escapeHTML(`Сопротивление ${targetName}${traumas ? `(-${traumas})` : ""} к ${attackName}`);
  return `<span class="fl-res-name lv${level}" data-tooltip-text="${tip}">${name}</span>`;
}

/** Блок на листе персонажа и НПС: базовые уровни, кликабельные кнопки */
export function resistanceSheetHtml(actor) {
  const buttons = TYPES.map((type) => {
    const { level, name, icon } = view(type, baseResistance(actor, type.id));
    const effective = effectiveResistance(actor, type.id);
    const note = effective !== level ? `. С учётом травмы: ${LEVELS[effective]}` : "";
    return `<button type="button" class="fl-res-btn" data-resist="${type.id}" title="${type.label} урон${note}. ЛКМ — повысить, ПКМ — понизить">
      <img src="${icon}" alt="${type.label}"><span class="fl-res-name lv${level}">${name}</span></button>`;
  }).join("");
  return `<div class="fl-inset fl-label"><img class="fl-res-head" src="${RESIST_HEADER_ICON}" alt=""> Сопротивления:</div>
    <div class="fl-inset fl-resists">${buttons}</div>`;
}

/** Блок в панели информации о токене: уровни с учётом травмы */
export function resistanceInfoHtml(actor) {
  const cells = TYPES.map((type) => {
    const { level, name, icon } = view(type, effectiveResistance(actor, type.id));
    const base = baseResistance(actor, type.id);
    const note = base !== level ? `<small>по листу: ${LEVELS[base]}</small>` : "";
    return `<div class="fl-res-cell"><img src="${icon}" alt="${type.label}" title="${type.label} урон"><span class="fl-res-name lv${level}">${name}</span>${note}</div>`;
  }).join("");
  const trauma = traumaPenalty(actor) ? `<p class="fl-res-note">Травмы: все сопротивления понижены на ${traumaPenalty(actor)}</p>` : "";
  return `<section class="fl-ti-sec fl-ti-resists"><h4>Сопротивления</h4><div class="fl-resists">${cells}</div>${trauma}</section>`;
}

export function activateResistanceListeners(sheet, html) {
  const step = (event, delta) => {
    event.preventDefault();
    event.stopPropagation();
    const type = event.currentTarget.dataset.resist;
    const level = baseResistance(sheet.actor, type);
    const next = clampLevel(level + delta);
    if (next !== level) sheet.actor.update({ [`system.resistances.${type}`]: next });
  };
  html.find(".fl-res-btn")
    .on("click", (event) => step(event, 1))
    .on("contextmenu", (event) => step(event, -1));
}
