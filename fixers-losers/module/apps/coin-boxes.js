/**
 * Монеты мешка: запись по каждой монете, раскладка по боксам и диалог добавления.
 *
 * Логика боя по-прежнему работает со счётчиками `coinPool` (цвет -> количество).
 * Здесь же хранится список `coinEntries`: по одной записи на каждую монету с указанием
 * стороны, типа и причины добавления. Он нужен для отрисовки иконок в боксах и подсказок.
 * После любого изменения пула список приводится в соответствие с ним через reconcileEntries().
 */

/** Максимум бонусных монет, которые может добавить одна сторона */
export const BONUS_LIMIT = { check: 4, clash: 6 };

/** Стандартная причина для всех монет атаки */
export const ATTACK_REASON = "Монета атаки";

/** В каком порядке монеты убираются из списка, когда счётчик уменьшился (базовые — в последнюю очередь) */
const REMOVAL_ORDER = ["effect", "bonus", "attack", "base"];

/** Подписи сторон */
const SIDE_TITLES = { player: "Игрок", master: "Мастер" };

function randomId() {
  return foundry.utils.randomID(8);
}

/**
 * Сторона, которой принадлежит цвет монеты. Для нейтральных цветов (белая, синяя, голубая) — null.
 * @param {string} color
 * @returns {"player"|"master"|null}
 */
export function defaultSide(color) {
  const owner = CONFIG.FIXERSLOSERS?.coinColors?.[color]?.owner;
  return owner === "player" || owner === "master" ? owner : null;
}

/**
 * Создать запись о монете.
 * @param {string} color
 * @param {"base"|"attack"|"bonus"|"effect"} kind
 * @param {"player"|"master"|null} side
 * @param {string} reason
 * @param {object} [extra]
 */
export function createEntry(color, kind, side, reason, extra = {}) {
  return {
    id: randomId(),
    color,
    kind,
    side: side === "master" ? "master" : (side === "player" ? "player" : (defaultSide(color) ?? "player")),
    reason: reason ?? "",
    ...extra
  };
}

/** Две базовые монеты: зелёная игрока и красная мастера */
export function baseEntries() {
  return [
    createEntry("green", "base", "player", "Базовая монета игрока"),
    createEntry("red", "base", "master", "Базовая монета мастера")
  ];
}

/**
 * Монеты атаки (причина у всех стандартная).
 * @param {object|null} attack        Атака (Item или её снимок)
 * @param {"player"|"master"} fallbackSide  Сторона для нейтральных цветов
 * @param {string} source             Метка источника: "self" — атака атакующего, "opponent" — атака оппонента
 */
export function attackEntries(attack, fallbackSide = "player", source = "self") {
  const coins = attack?.system?.coins;
  const out = [];
  if (!coins) return out;

  for (const color of Object.keys(coins)) {
    const count = Math.max(0, Math.floor(Number(coins[color]) || 0));
    for (let i = 0; i < count; i++) {
      out.push(createEntry(color, "attack", defaultSide(color) ?? fallbackSide, ATTACK_REASON, { source }));
    }
  }
  return out;
}

/** Сколько бонусных монет добавила сторона */
export function bonusCount(entries, side) {
  return entries.filter((entry) => entry.kind === "bonus" && entry.side === side).length;
}

/**
 * Убрать одну монету цвета (сначала эффекты и бонусы, базовую — в последнюю очередь).
 * @returns {object|null} удалённая запись
 */
export function removeOneEntry(entries, color) {
  for (const kind of REMOVAL_ORDER) {
    const index = entries.findLastIndex((entry) => entry.color === color && entry.kind === kind);
    if (index >= 0) return entries.splice(index, 1)[0];
  }
  return null;
}

/**
 * Привести список записей в соответствие со счётчиками пула. Меняет `entries` на месте.
 * Лишние записи убираются по порядку REMOVAL_ORDER, недостающие добавляются как «эффект».
 */
export function reconcileEntries(entries, pool, hint = "Эффект монеты") {
  const colors = new Set([...Object.keys(pool ?? {}), ...entries.map((entry) => entry.color)]);

  for (const color of colors) {
    const want = Math.max(0, Math.floor(Number(pool?.[color]) || 0));
    const have = entries.filter((entry) => entry.color === color).length;

    if (have < want) {
      for (let i = have; i < want; i++) entries.push(createEntry(color, "effect", null, hint));
    } else if (have > want) {
      for (let i = have; i > want; i--) removeOneEntry(entries, color);
    }
  }

  return entries;
}

function tooltipFor(entry, label) {
  return entry.reason ? `${label}: ${entry.reason}` : label;
}

/**
 * Данные для шаблона parts/coin-boxes.html.
 * В столкновении у стороны два бокса (монеты атаки и бонусные), в проверке — один.
 */
export function buildCoinView(entries, { isClash = false, bonusLimit = BONUS_LIMIT.check } = {}) {
  const cfg = CONFIG.FIXERSLOSERS?.coinColors ?? {};

  const toCoin = (entry) => {
    const label = cfg[entry.color]?.label ?? entry.color;
    return {
      id: entry.id,
      color: entry.color,
      kind: entry.kind,
      icon: cfg[entry.color]?.icon ?? "",
      label,
      tooltip: tooltipFor(entry, label)
    };
  };

  const buildSide = (side) => {
    const own = entries.filter((entry) => entry.side === side);
    const attack = isClash ? own.filter((e) => e.kind === "base" || e.kind === "attack").map(toCoin) : [];
    const mine = isClash ? own.filter((e) => e.kind === "bonus" || e.kind === "effect") : own;
    const count = own.filter((entry) => entry.kind === "bonus").length;

    return {
      side,
      isClash,
      title: SIDE_TITLES[side],
      attack,
      bonus: mine.map(toCoin),
      bonusCount: count,
      bonusLimit,
      full: count >= bonusLimit
    };
  };

  return {
    isClash,
    bonusLimit,
    player: buildSide("player"),
    master: buildSide("master"),
    all: entries.map(toCoin),
    total: entries.length
  };
}

/**
 * Окно добавления монеты: в столкновении спрашивает «бонус или монета атаки»,
 * для нейтральных цветов — сторону, затем причину (для монеты атаки она стандартная).
 * @returns {Promise<{kind:string, side:string, reason:string}|null>}
 */
export function promptAddCoin({ title, color, isClash = false }) {
  const ownerSide = defaultSide(color);

  const kindRow = isClash ? `
    <div class="form-group">
      <label>Что это за монета?</label>
      <div class="fl-radio-row">
        <label><input type="radio" name="kind" value="bonus" checked /> Бонус</label>
        <label><input type="radio" name="kind" value="attack" /> Монета атаки</label>
      </div>
    </div>` : "";

  const sideRow = ownerSide ? "" : `
    <div class="form-group">
      <label>Сторона</label>
      <select name="side">
        <option value="player">Игрок</option>
        <option value="master">Мастер</option>
      </select>
    </div>`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    new Dialog({
      title,
      content: `<form>
        ${kindRow}
        ${sideRow}
        <div class="form-group fl-reason-row">
          <label>Причина добавления</label>
          <input type="text" name="reason" placeholder="Например: расходник, триггер, действие" autofocus />
        </div>
      </form>`,
      buttons: {
        add: {
          icon: '<i class="fas fa-plus"></i>',
          label: "Добавить",
          callback: (html) => {
            const kind = isClash ? (html.find('[name="kind"]:checked').val() || "bonus") : "bonus";
            const side = ownerSide ?? (html.find('[name="side"]').val() === "master" ? "master" : "player");
            const typed = String(html.find('[name="reason"]').val() ?? "").trim();
            finish({ kind, side, reason: kind === "attack" ? ATTACK_REASON : (typed || "Без описания") });
          }
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: "Отмена",
          callback: () => finish(null)
        }
      },
      default: "add",
      render: (html) => {
        // Для монеты атаки причина стандартная — поле скрываем
        html.find('[name="kind"]').on("change", () => {
          const isAttack = html.find('[name="kind"]:checked').val() === "attack";
          html.find(".fl-reason-row").toggle(!isAttack);
        });
      },
      close: () => finish(null)
    }, { classes: ["dialog", "fixers-losers", "coin-add-dialog"] }).render(true);
  });
}
