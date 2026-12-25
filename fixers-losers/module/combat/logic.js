/**
 * Правила боя без привязки к Foundry: кто с кем сталкивается и в каком порядке это разрешается.
 * Заявка: { key, tokenId, slotId, targetId, targetSlotId, attackId, speed, player }. targetSlotId — конкретное
 * действие цели, по которому бьют (null — любое). Список заявок идёт в порядке заявления
 * (от меньшей Скорости к большей, при равенстве НПС раньше игроков).
 */

/** Старшинство: больше нуля, если a выше b. При равной Скорости персонаж игрока выше НПС. */
export const compareRank = (a, b) => a.speed - b.speed || Number(!!a.player) - Number(!!b.player);

/**
 * Разобрать заявки на пары.
 *  - ответ цели на атаку даёт столкновение при любой Скорости;
 *  - участник строго быстрее заявителя может перевести его атаку на себя;
 *  - из нескольких перехватчиков атаку получает самый быстрый, прежний остаётся с односторонней;
 *  - освободившаяся после перехвата атака снова сталкивается со встречной, если они направлены друг на друга.
 * @returns {{partner: Map<string,string>, redirects: Map<string,string>}}
 *   partner: ключ -> ключ соперника; redirects: ключ перехватчика -> id токена, с которого он перевёл атаку
 */
export function pairDeclarations(list) {
  const partner = new Map();
  const redirects = new Map();
  const byKey = new Map(list.map((d) => [d.key, d]));
  const fastest = (items) => items.sort((a, b) => compareRank(b, a))[0];

  list.forEach((d, index) => {
    const earlier = list.slice(0, index).filter((e) => e.tokenId === d.targetId && e.tokenId !== d.tokenId
      && (!d.targetSlotId || e.slotId === d.targetSlotId));
    // Из атак, направленных в нас, сначала берётся та, что целила именно в этот слот
    const aimed = (items) => items.sort((a, b) => (b.targetSlotId === d.slotId) - (a.targetSlotId === d.slotId) || compareRank(b, a))[0];
    const answers = (e) => e.targetId === d.tokenId;
    const allowed = (e) => answers(e) || d.speed > e.speed;
    const free = earlier.filter((e) => !partner.has(e.key));

    let chosen = aimed(free.filter(answers)) ?? fastest(free.filter(allowed));
    let freed = null;
    if (!chosen) {
      chosen = fastest(earlier.filter((e) => {
        const rival = byKey.get(partner.get(e.key));
        return rival && allowed(e) && d.speed > rival.speed;
      }));
      if (chosen) {
        const loser = partner.get(chosen.key);
        partner.delete(loser);
        redirects.delete(loser);
        freed = byKey.get(loser);
      }
    }
    if (!chosen) return;

    partner.set(d.key, chosen.key);
    partner.set(chosen.key, d.key);
    if (!answers(chosen)) redirects.set(d.key, chosen.targetId);

    // Атака, у которой отняли соперника, может столкнуться со встречной
    if (!freed) return;
    const position = list.indexOf(freed);
    const mutual = list.slice(0, index).filter((e, i) => {
      if (e === freed || partner.has(e.key) || e.tokenId === freed.tokenId) return false;
      if (e.tokenId !== freed.targetId || e.targetId !== freed.tokenId) return false;
      // Как и выше: прицел более позднего в конкретное действие должен совпадать
      const [early, late] = i < position ? [e, freed] : [freed, e];
      return !late.targetSlotId || late.targetSlotId === early.slotId;
    });
    const back = mutual.sort((a, b) => (b.targetSlotId === freed.slotId) - (a.targetSlotId === freed.slotId) || compareRank(b, a))[0];
    if (!back) return;
    partner.set(freed.key, back.key);
    partner.set(back.key, freed.key);
  });

  return { partner, redirects };
}

/**
 * Действия фазы разрешения: от высшей Скорости к низшей. В паре первым (a) стоит более быстрый,
 * при равной Скорости — игрок перед НПС, иначе тот, кто заявил атаку раньше.
 */
export function buildActions(list) {
  const { partner } = pairDeclarations(list);
  const byKey = new Map(list.map((d) => [d.key, d]));
  const used = new Set();
  const actions = [];

  list.forEach((d, order) => {
    if (used.has(d.key)) return;
    const other = byKey.get(partner.get(d.key));
    used.add(d.key);
    if (!other) {
      actions.push({ id: d.key, a: d, b: null, speed: d.speed, order });
      return;
    }
    used.add(other.key);
    const [a, b] = compareRank(other, d) > 0 ? [other, d] : [d, other];
    actions.push({ id: a.key, a, b, speed: a.speed, order: list.indexOf(a) });
  });

  return actions.sort(compareActions);
}

const compareActions = (x, y) => compareRank(y.a, x.a) || y.order - x.order;

/**
 * Очередь разрешения без участника. Действия с ним пропадают; если соперник по столкновению целил не в него
 * (его атаку перехватили), она остаётся односторонней против прежней цели.
 */
export function removeFromActions(actions, done, tokenId) {
  const result = [];
  for (const action of actions) {
    const { a, b } = action;
    const involved = a.tokenId === tokenId || (b ? b.tokenId === tokenId : a.targetId === tokenId);
    if (!involved) {
      result.push(action);
      continue;
    }
    if (!b || done.includes(action.id)) continue;
    const survivor = a.tokenId === tokenId ? b : a;
    if (survivor.tokenId === tokenId || survivor.targetId === tokenId) continue;
    result.push({ id: survivor.key, a: survivor, b: null, speed: survivor.speed, order: action.order, from: action.id });
  }
  return result.sort(compareActions);
}

/** Показывать ли окно боя заново: бой появился, начался другой или сменилась фаза */
export function combatKey(state) {
  return state ? `${state.id ?? ""}:${state.phase}:${state.round}` : null;
}

/** Чья монета разбивается по правилам раунда: id монеты или null. Само ничего не удаляет. */
export function suggestBroken(sides, drawn, drawnSide) {
  const self = ["blue", "yellow", "white"];
  if (self.includes(drawn.color)) return drawn.id;
  const losers = ["green", "orange"].includes(drawn.color) ? ["red", "black", "yellow"] : ["green", "orange"];
  for (const index of [1 - drawnSide, drawnSide]) {
    for (const color of losers) {
      const found = sides[index].coins.find((c) => !c.broken && c.color === color);
      if (found) return found.id;
    }
  }
  return null;
}
