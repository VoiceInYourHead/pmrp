/**
 * Состояние боя и команды над ним.
 *
 * Состояние лежит строкой во флаге сцены, поэтому его видят все. Изменяет его только клиент активного
 * мастера: игроки отправляют команды через сокет, мастер проверяет права и выполняет их по очереди.
 * Заявленные действия хранятся в слотах токенов (стрелки) и в фазе разрешения копируются в состояние.
 */
import { emitSocketMessage, SOCKET_NAMESPACE } from "../socket.js";
import { readSlots, writeSlots } from "../token-actions.js";
import { buildActions, pairDeclarations, suggestBroken, removeFromActions, compareRank } from "./logic.js";

const FLAG = "combat";
let cache = { raw: null, value: null };
let queue = Promise.resolve();

export function getCombat(scene = canvas?.scene) {
  const raw = scene?.getFlag(game.system.id, FLAG);
  if (!raw) return null;
  if (cache.raw !== raw) {
    const value = JSON.parse(raw);
    // Столкновение, сохранённое до удаления голубой монеты
    for (const side of value.clash?.sides ?? []) side.coins = side.coins.filter((c) => c.color !== "lightblue");
    cache = { raw, value };
  }
  return cache.value;
}

export const tokenDoc = (id, scene = canvas?.scene) => scene?.tokens.get(id) ?? null;
export const controls = (user, doc) => !!doc && (user.isGM || !!doc.actor?.testUserPermission(user, "OWNER"));
export const speedRange = (actor) => {
  const min = Math.floor(Number(actor?.system?.speed?.min ?? 1)) || 0;
  const max = Math.floor(Number(actor?.system?.speed?.max ?? 6)) || 0;
  return [Math.min(min, max), Math.max(min, max)];
};

/** Заявки из слотов токенов в порядке заявления */
export function declarations(state, scene = canvas?.scene) {
  const list = [];
  for (const entry of state.entries) {
    const slot = readSlots(tokenDoc(entry.tokenId, scene)).find((s) => s.id === entry.slotId);
    if (!slot?.target || slot.broken || !tokenDoc(slot.target, scene)) continue;
    list.push({ ...entry, targetId: slot.target, targetSlotId: slot.targetSlot, attackId: slot.attackId });
  }
  return list;
}

/** Чей сейчас ход заявки: первая запись без стрелки, пропуска и разбитого слота */
export function currentEntry(state, scene = canvas?.scene) {
  if (state?.phase !== "init") return null;
  return state.entries.find((entry) => entryStatus(state, entry, scene) === "waiting") ?? null;
}

export function entryStatus(state, entry, scene = canvas?.scene) {
  const slot = readSlots(tokenDoc(entry.tokenId, scene)).find((s) => s.id === entry.slotId);
  if (!tokenDoc(entry.tokenId, scene) || !slot || slot.broken) return "skipped";
  if (slot.target) return "declared";
  return state.skipped.includes(entry.key) ? "skipped" : "waiting";
}

/** Участники действия (токены обеих сторон; у односторонней вторая — цель) */
export const actionTokens = (action) => [action.a.tokenId, action.b?.tokenId ?? action.a.targetId];
export const currentAction = (state) => (state?.phase === "resolve" ? state.actions.find((a) => !state.done.includes(a.id)) ?? null : null);

export const attackCost = (item) => Math.max(0, Number(item?.system?.calculatedCost ?? item?.system?.light) || 0);
export const coinTotal = (item) => Object.values(item?.system?.coins ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);

export const isPlayer = (scene, tokenId) => !!scene?.tokens.get(tokenId)?.actor?.hasPlayerOwner;
/** На кого в этом действии можно потратить противодействие */
export const counterTargets = (action, scene = canvas?.scene) => [...new Set(actionTokens(action))].filter((id) => isPlayer(scene, id));

/* -------------------------------------------- */
/*  Отправка и выполнение команд                */
/* -------------------------------------------- */

export function send(name, data = {}) {
  const command = { name, data, sceneId: canvas.scene?.id };
  if (game.users.activeGM?.isSelf) return enqueue(command, game.user.id);
  if (!game.users.activeGM) return void ui.notifications.warn("Для боя нужен мастер в сессии.");
  emitSocketMessage("combatCommand", command);
}

function enqueue(command, userId) {
  queue = queue.then(() => execute(command, userId)).catch((error) => {
    console.error("Fixers-Losers | Ошибка команды боя:", command.name, error);
    ui.notifications.error("Бой: команда не выполнена, подробности в консоли (F12).");
  });
  return queue;
}

async function save(scene, state) {
  if (state) await scene.setFlag(game.system.id, FLAG, JSON.stringify(state));
  else await scene.unsetFlag(game.system.id, FLAG);
}

/** Убрать стрелки у перечисленных записей (или у всех записей боя) */
async function clearArrows(scene, entries) {
  for (const tokenId of new Set(entries.map((e) => e.tokenId))) {
    const doc = scene.tokens.get(tokenId);
    if (!doc) continue;
    const ids = entries.filter((e) => e.tokenId === tokenId).map((e) => e.slotId);
    await writeSlots(doc, readSlots(doc).map((s) => (ids.includes(s.id) ? { ...s, target: null, attackId: null, targetSlot: null } : s)));
  }
}

/**
 * Действия разыграны: убрать стрелки и атаки из их слотов. Общая атака токена снимается,
 * когда её больше не ждёт ни одно из оставшихся действий этого токена.
 */
async function spendActions(scene, state, used) {
  const waiting = state.actions.filter((a) => !state.done.includes(a.id)).flatMap((a) => [a.a, a.b]).filter(Boolean);
  for (const { tokenId, slotId, attackId } of used) {
    const doc = scene.tokens.get(tokenId);
    if (!doc) continue;
    await writeSlots(doc, readSlots(doc).map((s) => (s.id === slotId ? { ...s, target: null, targetSlot: null, attackId: null, pick: null } : s)));
    const chosen = doc.getFlag(game.system.id, "chosenAttack");
    if (chosen?.itemId === attackId && !waiting.some((w) => w.tokenId === tokenId && w.attackId === attackId)) {
      await doc.unsetFlag(game.system.id, "chosenAttack");
    }
  }
}

/** Убрать участника посреди боя вместе с его действиями */
async function removeParticipant(scene, state, tokenId) {
  const actions = removeFromActions(state.actions, state.done, tokenId);
  const kept = new Set(actions.flatMap((a) => (a.b ? [a.a.key, a.b.key] : [])));
  // Его стрелки и чужие стрелки в него; в уцелевших столкновениях стрелки остаются
  await clearArrows(scene, state.entries.filter((entry) => entry.tokenId === tokenId
    || (!kept.has(entry.key) && readSlots(scene.tokens.get(entry.tokenId)).find((s) => s.id === entry.slotId)?.target === tokenId)));

  const clashSurvives = state.clash && actions.some((a) => a.id === state.clash.actionId && !a.from);
  if (!clashSurvives) state.clash = null;
  for (const [userId, counter] of Object.entries(state.counters)) {
    const action = actions.find((a) => a.id === counter.actionId || a.from === counter.actionId);
    if (userId === tokenId || counter.targetId === tokenId || !action) delete state.counters[userId];
    else counter.actionId = action.id;
  }
  state.actions = actions.map(({ from, ...action }) => action);
  state.done = state.done.filter((id) => actions.some((a) => a.id === id));
  state.participants = state.participants.filter((id) => id !== tokenId);
  state.entries = state.entries.filter((entry) => entry.tokenId !== tokenId);
  state.skipped = state.skipped.filter((key) => !key.startsWith(`${tokenId}.`));
}

/** Бросить Скорость для каждого слота каждого участника */
async function rollRound(scene, state) {
  const entries = [];
  for (const tokenId of state.participants) {
    const doc = scene.tokens.get(tokenId);
    if (!doc) continue;
    const [min, max] = speedRange(doc.actor);
    for (const slot of readSlots(doc)) {
      const speed = min + Math.floor(Math.random() * (max - min + 1));
      const player = !!doc.actor?.hasPlayerOwner;
      entries.push({ key: `${tokenId}.${slot.id}`, tokenId, slotId: slot.id, speed, player, tie: Math.random() });
    }
  }
  entries.sort((a, b) => compareRank(a, b) || a.tie - b.tie);
  await clearArrows(scene, entries);
  Object.assign(state, { phase: "init", round: (state.round ?? 0) + 1, entries, skipped: [], actions: [], done: [], counters: {}, clash: null });
}

const coin = (color, reason) => ({ id: foundry.utils.randomID(8), color, reason, broken: false });

/** Сторона столкновения: базовая монета и монеты атаки; без атаки монет нет */
function makeSide(scene, tokenId, attackId) {
  const actor = scene.tokens.get(tokenId)?.actor;
  const attack = attackId ? actor?.items.get(attackId) : null;
  const coins = [];
  if (attack) {
    coins.push(actor.hasPlayerOwner ? coin("green", "Базовая монета") : coin("red", "Базовая монета"));
    for (const [color, count] of Object.entries(attack.system.coins ?? {})) {
      for (let i = 0; i < (Number(count) || 0); i++) coins.push(coin(color, `Монета атаки «${attack.name}»`));
    }
  }
  return { tokenId, attackId: attack?.id ?? null, coins };
}

/** Слева — сторона игрока, если соперник не игрок; иначе более быстрый */
function makeClash(scene, action) {
  const sides = [
    makeSide(scene, action.a.tokenId, action.a.attackId),
    makeSide(scene, action.b?.tokenId ?? action.a.targetId, action.b?.attackId)
  ];
  const isPlayer = (side) => !!scene.tokens.get(side.tokenId)?.actor?.hasPlayerOwner;
  if (!isPlayer(sides[0]) && isPlayer(sides[1])) sides.reverse();
  return { actionId: action.id, sides, drawn: null, suggest: null };
}

async function execute({ name, data, sceneId }, userId) {
  const user = game.users.get(userId);
  const scene = game.scenes.get(sceneId);
  if (!user || !scene) return;
  const stored = getCombat(scene);
  const state = stored ? foundry.utils.deepClone(stored) : null;
  const may = (tokenId) => controls(user, scene.tokens.get(tokenId));

  if (name === "create") {
    if (!user.isGM || state) return;
    return save(scene, { id: foundry.utils.randomID(8), phase: "setup", round: 0, participants: [] });
  }
  if (!state) return;

  if (name === "add" || name === "remove") {
    if (!user.isGM || state.phase !== "setup") return;
    const ids = data.tokenIds.filter((id) => scene.tokens.get(id)?.actor);
    state.participants = name === "add"
      ? [...new Set([...state.participants, ...ids])]
      : state.participants.filter((id) => !ids.includes(id));
  } else if (name === "start" || name === "newRound") {
    if (!user.isGM || !state.participants.length) return;
    await rollRound(scene, state);
  } else if (name === "end") {
    if (!user.isGM) return;
    if (state.entries) await clearArrows(scene, state.entries);
    return save(scene, null);
  } else if (name === "skip") {
    const entry = currentEntry(state, scene);
    if (!entry || entry.key !== data.key || !may(entry.tokenId)) return;
    state.skipped.push(entry.key);
  } else if (name === "unskip") {
    if (!user.isGM || state.phase !== "init") return;
    state.skipped = state.skipped.filter((key) => key !== data.key);
  } else if (name === "kick") {
    if (!user.isGM || state.phase === "setup" || !state.participants.includes(data.tokenId)) return;
    await removeParticipant(scene, state, data.tokenId);
  } else if (name === "skipAction") {
    const action = currentAction(state);
    if (!user.isGM || !action || action.id !== data.actionId) return;
    // Пропуск: действие не разыгрывается, противодействия на него возвращаются, атаки остаются в слотах
    state.done.push(action.id);
    state.clash = null;
    for (const [id, counter] of Object.entries(state.counters)) if (counter.actionId === action.id) delete state.counters[id];
    await clearArrows(scene, [action.a, action.b].filter(Boolean));
  } else if (name === "toResolve") {
    if (!user.isGM || state.phase !== "init") return;
    state.actions = buildActions(declarations(state, scene));
    state.phase = "resolve";
  } else if (name === "counter") {
    const action = currentAction(state);
    if (!action || state.clash || state.counters[data.tokenId] || !may(data.tokenId)) return;
    // Противодействие тратят только игроки и только на игроков — участников разрешаемого действия
    if (!state.participants.includes(data.tokenId) || !isPlayer(scene, data.tokenId)) return;
    if (!counterTargets(action, scene).includes(data.targetId)) return;
    state.counters[data.tokenId] = { actionId: action.id, targetId: data.targetId, ...data.counter };
  } else if (name === "uncounter") {
    const used = state.counters[data.tokenId];
    if (!used || used.actionId !== currentAction(state)?.id || state.clash || !may(data.tokenId)) return;
    delete state.counters[data.tokenId];
  } else if (name === "resolve") {
    const action = currentAction(state);
    if (!action || state.clash || !(user.isGM || actionTokens(action).some(may))) return;
    state.clash = makeClash(scene, action);
  } else {
    if (!(await clashCommand(scene, state, user, name, data))) return;
  }
  await save(scene, state);
}

/** Кто может управлять окном столкновения: участники и потратившие на него противодействие */
export function clashControllers(state) {
  if (!state?.clash) return [];
  const counters = Object.entries(state.counters).filter(([, c]) => c.actionId === state.clash.actionId).map(([id]) => id);
  return [...new Set([...state.clash.sides.map((s) => s.tokenId), ...counters])];
}

async function clashCommand(scene, state, user, name, data) {
  const clash = state.clash;
  if (!clash || !(user.isGM || clashControllers(state).some((id) => controls(user, scene.tokens.get(id))))) return false;
  const side = clash.sides[data.side];
  const found = side?.coins.find((c) => c.id === data.id);

  switch (name) {
    case "coinAdd":
      if (!side || !CONFIG.FIXERSLOSERS.coinColors[data.color]) return false;
      side.coins.push(coin(data.color, "Без причины"));
      return true;
    case "coinBreak":
    case "coinRestore":
      if (!found) return false;
      found.broken = name === "coinBreak";
      return true;
    case "coinDelete":
      if (!found) return false;
      side.coins = side.coins.filter((c) => c !== found);
      return true;
    case "coinReason":
      if (!found) return false;
      found.reason = String(data.reason).trim().slice(0, 200) || "Без причины";
      return true;
    case "round": {
      const bag = clash.sides.flatMap((s, index) => s.coins.filter((c) => !c.broken).map((c) => ({ c, index })));
      if (clash.sides.some((s) => !s.coins.some((c) => !c.broken))) return false;
      const pick = bag[Math.floor(Math.random() * bag.length)];
      clash.drawn = pick.c.id;
      // Счётчик нажатий: одна и та же монета может выпасть подряд, а анимация нужна каждый раз
      clash.draws = (clash.draws ?? 0) + 1;
      clash.suggest = suggestBroken(clash.sides, pick.c, pick.index);
      return true;
    }
    case "damage": {
      const amount = Math.floor(Number(data.amount) || 0);
      const actor = scene.tokens.get(data.tokenId)?.actor;
      if (!actor || amount <= 0 || amount > 999 || !clashControllers(state).includes(data.tokenId)) return false;
      await actor.takeDamage(amount, "Столкновение");
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ token: scene.tokens.get(data.tokenId) }),
        content: `<div class="fixers-losers-chat"><p><strong>${foundry.utils.escapeHTML(scene.tokens.get(data.tokenId).name)}</strong> получает ${amount * actor.damageTakenMultiplier} урона</p></div>`
      });
      return false;
    }
    case "finish": {
      const lines = [];
      for (const id of clashControllers(state)) {
        const doc = scene.tokens.get(id);
        const light = doc?.actor?.system?.light;
        const spend = Math.max(0, Math.floor(Number(data.light?.[id]) || 0));
        if (!light || !spend) continue;
        await doc.actor.update({ "system.light.value": Math.max(0, light.value - spend) });
        lines.push(`<li>${foundry.utils.escapeHTML(doc.name)}: −${spend} света</li>`);
      }
      if (lines.length) await ChatMessage.create({ content: `<div class="fixers-losers-chat"><h4>Потраченный свет</h4><ul>${lines.join("")}</ul></div>` });
      const action = state.actions.find((a) => a.id === clash.actionId);
      state.done.push(action.id);
      state.clash = null;
      await spendActions(scene, state, [action.a, action.b].filter(Boolean));
      return true;
    }
    case "abort":
      if (!user.isGM) return false;
      state.clash = null;
      return true;
    default:
      return false;
  }
}

/** Пары для стрелок: по заявкам (фаза инициативы) или по действиям (фаза разрешения) */
export function arrowPairs(state) {
  const pairs = new Map();
  if (state?.phase === "init") {
    const list = declarations(state);
    const byKey = new Map(list.map((d, order) => [d.key, { ...d, order }]));
    for (const [a, b] of pairDeclarations(list).partner) pairs.set(a, { self: byKey.get(a), other: byKey.get(b) });
  } else if (state?.phase === "resolve") {
    for (const action of state.actions) {
      if (!action.b || state.done.includes(action.id)) continue;
      pairs.set(action.a.key, { self: { ...action.a, order: 0 }, other: action.b });
      pairs.set(action.b.key, { self: { ...action.b, order: 1 }, other: { ...action.a, order: 0 } });
    }
  }
  return pairs;
}

export function registerCombatSocket() {
  Hooks.once("ready", () => game.socket?.on(SOCKET_NAMESPACE, (message) => {
    if (message?.type !== "combatCommand" || !game.users.activeGM?.isSelf) return;
    enqueue(message, message.senderId);
  }));
}
