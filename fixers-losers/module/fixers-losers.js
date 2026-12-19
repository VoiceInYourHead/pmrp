/**
 * Fixers-Losers Game System
 * Система "Фиксеры-Неудачники" для Foundry VTT
 */

// Импорт модулей
import { FixersLosersActor } from "./documents/actor.js";
import { FixersLosersItem } from "./documents/item.js";
import { FixersLosersCharacterSheet } from "./sheets/character-sheet.js";
import { FixersLosersNPCSheet } from "./sheets/npc-sheet.js";
import { FixersLosersItemSheet } from "./sheets/item-sheet.js";
import { CoinPoolDialog } from "./apps/coin-pool-dialog.js";
import { ClashDialog } from "./apps/clash-dialog.js";
import { ClashSession } from "./apps/clash-session.js";
import { ClashBroadcast } from "./apps/clash-broadcast.js";
import { registerFloatingTextHooks, bindFloatingTextSocket, announce, announceUse } from "./floating-text.js";
import { registerTokenHudHooks } from "./token-hud.js";
import { registerTokenActions } from "./token-actions.js";
import { registerTokenInfoHooks } from "./token-info.js";
import { migrateLegacyStatuses, migrateEquipmentModifiers, removeLegacyItemTypes } from "./migration.js";

/* -------------------------------------------- */
/*  Coin icons                                  */
/* -------------------------------------------- */

/** Папка с иконками монет */
const COIN_ICON_PATH = "systems/fixers-losers/assets/ui_icons/coins";

/**
 * HTML-иконка монеты заданного цвета (для чата и JS-строк).
 * Если для цвета нет иконки, возвращается эмодзи.
 * @param {string} color  Ключ цвета из CONFIG.FIXERSLOSERS.coinColors
 * @returns {string}
 */
function coinImg(color) {
  const cfg = CONFIG.FIXERSLOSERS?.coinColors?.[color];
  if (!cfg) return "⚪";
  if (!cfg.icon) return cfg.emoji ?? "⚪";
  return `<img class="coin-img" src="${cfg.icon}" alt="${cfg.label}" title="${cfg.label}" />`;
}

/* -------------------------------------------- */
/*  UI icons (вместо эмодзи)                    */
/* -------------------------------------------- */

const ASSET_PATH = "systems/fixers-losers/assets";

/** Реестр иконок интерфейса: ключ -> путь относительно assets/ и подпись */
const UI_ICONS = {
  health:      { src: "effects/Ailing_Heart.png", label: "Здоровье" },
  healthHeal:  { src: "effects/HP_Healing.png", label: "Лечение здоровья" },
  healthDamage:{ src: "effects/Bleed_ID.png", label: "Урон по здоровью" },
  sanity:      { src: "ui_icons/Sanity.png", label: "Разум" },
  sanityHeal:  { src: "ui_icons/КЛЛечениеПсихикиИконка.png", label: "Лечение разума" },
  sanityNeg:   { src: "effects/SP_Loss_Efficiency.png", label: "Негативное значение Разума" },
  sanityPos:   { src: "effects/SP_Heal_Efficiency.png", label: "Позитивное значение Разума" },
  light:       { src: "ui_icons/LightIcon.png", label: "Свет" },
  touchLight:  { src: "effects/Tiansha_Star's_Blade_-_Arayashiki_-天殺星刀阿賴耶識-.png", label: "Прикосновение к свету" },
  starlight:   { src: "ui_icons/Star_of_the_Beginning_MD5_Buff.png", label: "Готово" },
  dice:        { src: "ui_icons/Legend_Icon.png", label: "Проверка" },
  broken:      { src: "ui_icons/DiceBrokenIcon.png", label: "Разбито" },
  rest:        { src: "ui_icons/Rest_Stop_Encounter_Icon.png", label: "Отдых" },
  attack:      { src: "ui_icons/SkillAttack.png", label: "Атака" },
  clash:       { src: "ui_icons/Counter.png", label: "Столкновение" },
  slash:       { src: "ui_icons/Slash.png", label: "Рубящая" },
  pierce:      { src: "ui_icons/Pierce.png", label: "Колющая" },
  blunt:       { src: "ui_icons/Blunt.png", label: "Дробящая" },
  counter:     { src: "ui_icons/SkillDefense.png", label: "Противодействие" },
  dodge:       { src: "ui_icons/Evade.png", label: "Уклонение" },
  block:       { src: "ui_icons/Guard.png", label: "Блок" },
  lunge:       { src: "ui_icons/Counter.png", label: "Выпад" },
  box:         { src: "ui_icons/Prev_Floor_Icon.png", label: "Предмет" },
  history:     { src: "ui_icons/Story_Icon.png", label: "История" },
  reset:       { src: "ui_icons/Door_Icon.png", label: "Сброс" },
  start:       { src: "ui_icons/Double_Sword_Encounter_Icon.png", label: "Начать" },
  burnout:     { src: "effects/Smoke.png", label: "Выгорание" },
  trauma:      { src: "effects/Crippling_Injury.png", label: "Травма" },
  exhaustion:  { src: "effects/Stressed.png", label: "Истощение" },
  reactions:   { src: "effects/Lightning.png", label: "Реакции" },
  zeal:        { src: "effects/Ember.png", label: "Рвение" },
  warning:     { src: "effects/Fear.png", label: "Внимание" },
  death:       { src: "effects/Tear-sharpened.png", label: "На краю гибели" }
};

/** Иконки грехов (по русскому названию) */
const SIN_ICONS = {
  "Гнев": "LcbSinWrath",
  "Похоть": "LcbSinLust",
  "Лень": "LcbSinSloth",
  "Чревоугодие": "LcbSinGluttony",
  "Уныние": "LcbSinGloom",
  "Высокомерие": "LcbSinPride",
  "Зависть": "LcbSinEnvy"
};

/**
 * HTML-иконка интерфейса по ключу (для чата, JS-строк и шаблонов).
 * Если ключа нет, возвращается пустая строка.
 * @param {string} key  Ключ из UI_ICONS
 * @returns {string}
 */
function uiIcon(key) {
  const cfg = UI_ICONS[key];
  if (!cfg) return "";
  const src = encodeURI(`${ASSET_PATH}/${cfg.src}`);
  return `<img class="ui-icon ui-icon-${key}" src="${src}" alt="${cfg.label}" title="${cfg.label}" />`;
}

/**
 * Иконка греха по названию (пустая строка, если грех не выбран).
 * @param {string} name
 * @returns {string}
 */
function sinIcon(name) {
  const file = SIN_ICONS[name];
  if (!file) return "";
  const src = encodeURI(`${ASSET_PATH}/ui_icons/${file}.png`);
  return `<img class="ui-icon ui-icon-sin" src="${src}" alt="${name}" title="${name}" />`;
}

/* -------------------------------------------- */
/*  Init Hook                                   */
/* -------------------------------------------- */

Hooks.once('init', async function() {
  console.log('Fixers-Losers | Инициализация системы');

  // Конфигурация системы (СНАЧАЛА конфиг, потом использование!)
  CONFIG.FIXERSLOSERS = {
    coinColors: {
      green: { label: "Зелёная", emoji: "🟢", icon: `${COIN_ICON_PATH}/Coin_green.png`, owner: "player" },
      red: { label: "Красная", emoji: "🔴", icon: `${COIN_ICON_PATH}/Coin_-_Unbreakable.png`, owner: "master" },
      orange: { label: "Оранжевая", emoji: "🟠", icon: `${COIN_ICON_PATH}/Coin_orange.png`, owner: "player" },
      black: { label: "Чёрная", emoji: "⚫", icon: `${COIN_ICON_PATH}/Coin_black.png`, owner: "master" },
      white: { label: "Белая", emoji: "⚪", icon: `${COIN_ICON_PATH}/Coin_white.png`, owner: "neutral" },
      yellow: { label: "Жёлтая", emoji: "🟡", icon: `${COIN_ICON_PATH}/Coin_yellow.png`, owner: "master" },
      blue: { label: "Синяя", emoji: "🔵", icon: `${COIN_ICON_PATH}/Coin_blue.png`, owner: "support" },
      lightblue: { label: "Голубая", emoji: "🩵", icon: `${COIN_ICON_PATH}/Coin_lightblue.png`, owner: "combo" }
    },

    damageTypes: {
      slash: "Рубящая",
      pierce: "Колющая",
      blunt: "Дробящая"
    },

    // Типы противодействия (иконка — ключ в UI_ICONS)
    counterTypes: {
      dodge: "Уклонение",
      block: "Блок",
      lunge: "Выпад"
    },

    sins: [
      "Гнев", "Похоть", "Лень", "Чревоугодие",
      "Уныние", "Высокомерие", "Зависть"
    ],

    virtues: [
      "Терпение", "Вера", "Мужество", "Милосердие",
      "Надежда", "Справедливость", "Благоразумие"
    ],

    origins: [
      "Из Окраин", "Из Подворотен", "Из Гнезда"
    ]
  };

  // Генератор HTML-иконок монет, доступный из любых модулей системы
  CONFIG.FIXERSLOSERS.coinImg = coinImg;
  CONFIG.FIXERSLOSERS.uiIcon = uiIcon;
  CONFIG.FIXERSLOSERS.sinIcon = sinIcon;
  CONFIG.FIXERSLOSERS.announce = announce;
  CONFIG.FIXERSLOSERS.announceUse = announceUse;

  // Определяем namespace для системы
  game.fixerslosers = {
    FixersLosersActor,
    FixersLosersItem,
    CoinPoolDialog,
    ClashDialog,
    ClashSession,
    ClashBroadcast,
    config: CONFIG.FIXERSLOSERS
  };

  // Регистрация классов документов
  CONFIG.Actor.documentClass = FixersLosersActor;
  CONFIG.Item.documentClass = FixersLosersItem;

  // Регистрация листов
  foundry.documents.collections.Actors.unregisterSheet("core", foundry.appv1.sheets.ActorSheet);
  foundry.documents.collections.Actors.registerSheet("fixers-losers", FixersLosersCharacterSheet, {
    types: ["character"],
    makeDefault: true,
    label: "Лист персонажа"
  });

  foundry.documents.collections.Actors.registerSheet("fixers-losers", FixersLosersNPCSheet, {
    types: ["npc"],
    makeDefault: true,
    label: "Лист НПС"
  });

  foundry.documents.collections.Items.unregisterSheet("core", foundry.appv1.sheets.ItemSheet);
  foundry.documents.collections.Items.registerSheet("fixers-losers", FixersLosersItemSheet, {
    makeDefault: true,
    label: "Лист предмета"
  });

  // Регистрация Handlebars helpers
  _registerHandlebarsHelpers();

  // Надписи над токенами и HUD при наведении
  registerFloatingTextHooks();
  registerTokenHudHooks();
  registerTokenActions();
  registerTokenInfoHooks();

  // Предзагрузка partial-шаблонов (блоки статусов и атак общие для листов персонажа и НПС)
  const preloadTemplates = foundry.applications?.handlebars?.loadTemplates ?? globalThis.loadTemplates;
  await preloadTemplates([
    "systems/fixers-losers/templates/parts/statuses.html",
    "systems/fixers-losers/templates/parts/attacks.html",
    "systems/fixers-losers/templates/parts/coin-boxes.html",
    "systems/fixers-losers/templates/parts/trigger-list.html",
    "systems/fixers-losers/templates/parts/counters.html",
    "systems/fixers-losers/templates/parts/race-card.html",
    "systems/fixers-losers/templates/parts/race-traits.html"
  ]);

  console.log('Fixers-Losers | Система инициализирована');
});

/* -------------------------------------------- */
/*  Scene Control Button                        */
/* -------------------------------------------- */

Hooks.on("getSceneControlButtons", (controls) => {
  try {
    const toolName = "fixers-losers-clash";
    const isV13 = game.release.generation >= 13;

    if (isV13) {
      // Foundry V13+: controls — объект групп
      if (controls?.tokens?.tools) {
        controls.tokens.tools[toolName] = {
          name: toolName,
          title: "Столкновение",
          icon: "fa-solid fa-swords",
          order: Object.keys(controls.tokens.tools).length,
          button: true,
          visible: true,
          onChange: () => ClashSession.handleToolClick() // В V13 используется onChange!
        };
      }
    } else {
      // Foundry V10-V12: controls — массив групп
      const tokenControl = controls.find((control) => control.name === "token");
      if (!tokenControl) return;

      tokenControl.tools ??= [];
      if (tokenControl.tools.some((tool) => tool.name === toolName)) return;

      tokenControl.tools.push({
        name: toolName,
        title: "Столкновение",
        icon: "fas fa-swords",
        button: true,
        visible: true,
        onClick: () => ClashSession.handleToolClick() // В V12 используется onClick
      });
    }
  } catch (error) {
    console.error("Fixers-Losers | Ошибка при добавлении кнопки столкновения:", error);
  }
});

/* -------------------------------------------- */
/*  Ready Hook                                  */
/* -------------------------------------------- */

Hooks.once('ready', async function() {
  ClashSession.initialize();
  ClashBroadcast.initialize();
  bindFloatingTextSocket();

  // Перенос старых статусов (массива в листе) в предметы
  await migrateLegacyStatuses();

  // Модификаторы снаряжения удалены: их данные превращаются в триггеры снаряжения
  await migrateEquipmentModifiers();

  // Старые классы (species, modifier) удалены: убираем их предметы из мира
  await removeLegacyItemTypes();
  console.log('Fixers-Losers | Система готова');
});

/* -------------------------------------------- */
/*  Handlebars Helpers                          */
/* -------------------------------------------- */

function _registerHandlebarsHelpers() {
  Handlebars.registerHelper('times', function(n, block) {
    let result = '';
    for(let i = 0; i < n; ++i) {
      result += block.fn(i);
    }
    return result;
  });

  Handlebars.registerHelper('coinEmoji', function(color) {
    return CONFIG.FIXERSLOSERS.coinColors[color]?.emoji || '⚪';
  });

  Handlebars.registerHelper('coinIcon', function(color) {
    return new Handlebars.SafeString(coinImg(color));
  });

  Handlebars.registerHelper('uiIcon', function(key) {
    return new Handlebars.SafeString(uiIcon(key));
  });

  Handlebars.registerHelper('sinIcon', function(name) {
    return new Handlebars.SafeString(sinIcon(name));
  });

  Handlebars.registerHelper('coinLabel', function(color) {
    return CONFIG.FIXERSLOSERS.coinColors[color]?.label || color;
  });

  Handlebars.registerHelper('concat', function() {
    let result = '';
    for(let i = 0; i < arguments.length - 1; i++) {
      result += arguments[i];
    }
    return result;
  });

  Handlebars.registerHelper('eq', function(a, b) {
    return a === b;
  });

  Handlebars.registerHelper('gt', function(a, b) {
    return a > b;
  });

  Handlebars.registerHelper('lt', function(a, b) {
    return a < b;
  });

  Handlebars.registerHelper('add', function(a, b) {
    return a + b;
  });

  Handlebars.registerHelper('subtract', function(a, b) {
    return a - b;
  });

  Handlebars.registerHelper('mult', function(a, b) {
    return a * b;
  });

  Handlebars.registerHelper('divide', function(a, b) {
    return b !== 0 ? a / b : 0;
  });

  Handlebars.registerHelper('checked', function(value) {
    return value ? 'checked' : '';
  });
}

/* -------------------------------------------- */
/*  Chat Message Hooks                          */
/* -------------------------------------------- */

Hooks.on('renderChatMessage', (message, html, data) => {
  // Добавляем обработчики для кнопок в сообщениях чата
  html.find('.coin-draw').click(_onCoinDraw.bind(message));
  html.find('.clash-round').click(_onClashRound.bind(message));
});

async function _onCoinDraw(event) {
  event.preventDefault();
  const button = event.currentTarget;
  const messageId = this.id;

  // Логика вытягивания монеты
  // TODO: Реализовать
  ui.notifications.info("Функция вытягивания монеты в разработке");
}

async function _onClashRound(event) {
  event.preventDefault();
  const button = event.currentTarget;
  const messageId = this.id;

  // Логика раунда столкновения
  // TODO: Реализовать
  ui.notifications.info("Функция раунда столкновения в разработке");
}
