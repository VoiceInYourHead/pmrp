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
/*  Init Hook                                   */
/* -------------------------------------------- */

Hooks.once('init', async function() {
  console.log('Fixers-Losers | Инициализация системы');

  // Конфигурация системы (СНАЧАЛА конфиг, потом использование!)
  CONFIG.FIXERSLOSERS = {
    coinColors: {
      green: { label: "Зелёная", emoji: "🟢", owner: "player" },
      red: { label: "Красная", emoji: "🔴", owner: "master" },
      orange: { label: "Оранжевая", emoji: "🟠", owner: "player" },
      black: { label: "Чёрная", emoji: "⚫", owner: "master" },
      white: { label: "Белая", emoji: "⚪", owner: "neutral" },
      yellow: { label: "Жёлтая", emoji: "🟡", owner: "master" },
      blue: { label: "Синяя", emoji: "🔵", owner: "support" },
      lightblue: { label: "Голубая", emoji: "🩵", owner: "combo" }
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
