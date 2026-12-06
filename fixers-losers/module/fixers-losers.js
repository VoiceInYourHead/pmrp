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

    sins: [
      "Гнев", "Похоть", "Лень", "Чревоугодие",
      "Уныние", "Высокомерие", "Зависть"
    ],

    virtues: [
      "Терпение", "Вера", "Мужество", "Милосердие",
      "Надежда", "Справедливость", "Благоразумие"
    ],

    species: [
      "Человек", "Кровопийца", "Зверолюд", "Жук", "Протезник"
    ],

    origins: [
      "Из Окраин", "Из Подворотен", "Из Гнезда"
    ]
  };

  // Генератор HTML-иконок монет, доступный из любых модулей системы
  CONFIG.FIXERSLOSERS.coinImg = coinImg;

  // Определяем namespace для системы
  game.fixerslosers = {
    FixersLosersActor,
    FixersLosersItem,
    CoinPoolDialog,
    ClashDialog,
    ClashSession,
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

  // Предзагрузка partial-шаблонов (блок статус-эффектов общий для листов персонажа и НПС)
  const preloadTemplates = foundry.applications?.handlebars?.loadTemplates ?? globalThis.loadTemplates;
  await preloadTemplates(["systems/fixers-losers/templates/parts/statuses.html"]);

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
