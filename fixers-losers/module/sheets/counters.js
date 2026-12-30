/**
 * Противодействие на листе персонажа: значок в общей рамке с одной из трёх фиксированных иконок.
 * Поведение (карточка при наведении и т.д.) — в attacks.js.
 */

import { counterFrame, counterIconOf } from "./attacks.js";

/** Подготовить context.counterViews для шаблона parts/counters.html */
export function prepareCounters(sheet, context) {
  context.counterViews = (context.counters ?? []).map((counter) => ({
    id: counter._id,
    name: counter.name,
    frame: counterFrame,
    icon: counterIconOf(counter.system?.counterType)
  }));
}
