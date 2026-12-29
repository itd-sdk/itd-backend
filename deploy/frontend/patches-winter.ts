/**
 * Patches of the winter game (itd-frontend/events/newyear/play/assets). openitd has no lights to pay with: the house
 * and the shop are free, so the prices, the wallet and the pages about earning lights go away.
 * Minified names differ between releases of the game: the patterns match any identifier.
 */
import type { Patch } from './patches'

const id = '[\\w$]+'

export function winterPatches(): Patch[] {
  return [
    {
      name: 'winter: furniture prices',
      // the prices follow the list of furniture kinds, which ends with the table
      find: new RegExp(`(\\(\`Стол\`\\)\\],${id}=)\\[(\\d+(?:,\\d+)*)\\]`, 'g'),
      replace: (_, head, prices) => `${head}[${prices.split(',').map(() => 0).join(',')}]`,
      done: new RegExp(`\\(\`Стол\`\\)\\],${id}=\\[0(?:,0)*\\]`)
    },
    {
      name: 'winter: the wallet in the house',
      find: new RegExp(`(${id})\\.classList\\.add\\(\`hut-money\`\\)(?!,)`, 'g'),
      replace: (m, el) => `${m},${el}.style.display=\`none\``,
      done: new RegExp(`hut-money\`\\),${id}\\.style\\.display=\`none\``)
    },
    {
      name: 'winter: the house for sale',
      find: new RegExp(
        `(${id})\\.textContent=(${id})\\?(${id})\\(\`После покупки у тебя останется \`\\)\\+${id}\\(${id}-60\\)\\+\`\\.\`:(${id}\\[${id}\\]),` +
          `(${id})\\.textContent=${id}<60\\?[^,]*?:\\2\\?\\3\\(\`Получить ключ\`\\):\\3\\(\`Купить за \`\\)\\+${id}\\(60\\),\\5\\.disabled=${id}<60`,
        'g'
      ),
      replace: (_, note, sure, n, about, button) =>
        `${note}.textContent=${about},${button}.textContent=${sure}?${n}(\`Получить ключ\`):${n}(\`Выбрать этот дом\`),${button}.disabled=!1`,
      done: /`Выбрать этот дом`/
    },
    {
      name: 'winter: lights at the sale sign',
      find: new RegExp(`(${id})\\((${id})\\(\`У тебя \`\\)\\+${id}\\(${id}\\.wallet\\)\\),(${id})\\(\\2\\(\`Дом продаётся\`\\)`, 'g'),
      replace: (_, status, n, open) => `${status}(\`\`),${open}(${n}(\`Дом продаётся\`)`,
      done: new RegExp(`\\(\`\`\\),${id}\\(${id}\\(\`Дом продаётся\`\\)`)
    },
    {
      name: 'winter: where to get a house',
      find: new RegExp(
        `(${id})\\((${id})\\(\`У тебя \`\\)\\+${id}\\(${id}\\.wallet\\)\\+\\(.*?\`\\.\`\\)\\),\\1\\(\\2\\(\`Загляни во двор слева от куба\\. Нажми на табличку «Продаётся» у крыльца и выбери дом за \`\\)\\+60\\+\\2\\(\` огоньков\\.\`\\)\\)`,
        'g'
      ),
      replace: (_, p, n) => `${p}(${n}(\`Загляни во двор слева от куба. Нажми на табличку «Продаётся» у крыльца и выбери дом. Он бесплатный.\`))`,
      done: /выбери дом\. Он бесплатный\./
    },
    {
      name: 'winter: lights in the backpack',
      find: new RegExp(`${id}\\(\`light\`,${id}\\(\`Огоньки: \\{1\\}\`,${id}\\.wallet\\),${id}\\),`, 'g'),
      replace: () => '',
      done: new RegExp(`\`Мои шары: \\{1\\}\`,${id}\\(\\)\\.length\\),\\(\\)=>${id}\\(\\)\\),${id}\\(\`gift\``)
    },
    {
      name: 'winter: prices in the shop',
      find: new RegExp(`(${id})\\?(${id})\\(\`У тебя\`\\):String\\(${id}\\[${id}\\]\\)\\+\` ✦\``, 'g'),
      replace: (_, owned, n) => `${owned}?${n}(\`У тебя\`):${n}(\`Бесплатно\`)`,
      done: new RegExp(`\\(\`У тебя\`\\):${id}\\(\`Бесплатно\`\\)`)
    },
    {
      name: 'winter: the price of the chosen thing',
      find: new RegExp(`(${id})\\?(${id})\\(\`Уже куплено\`\\):${id}\\.wallet>=${id}\\?.*?\` ✦\`:\\2\\(\`Нужно ещё \`\\)\\+${id}\\(${id}-${id}\\.wallet\\)`, 'g'),
      replace: (_, owned, n) => `${owned}?${n}(\`Уже куплено\`):${n}(\`Бесплатно\`)`,
      done: new RegExp(`\\(\`Уже куплено\`\\):${id}\\(\`Бесплатно\`\\)`)
    },
    {
      name: 'winter: buying a thing tried in the room',
      find: new RegExp(
        `(${id})\\(\`Купить за \`\\)\\+${id},(.*?)${id}\\(\`p\`,\\{\\},(${id})<0\\?${id}\\(\`Нужно ещё \`\\)\\+${id}\\(-\\3\\):${id}\\(\`Останется \`\\)\\+${id}\\(\\3\\)\\),`,
        'g'
      ),
      replace: (_, n, between) => `${n}(\`Взять бесплатно\`),${between}`,
      done: /`Взять бесплатно`/
    },
    {
      name: 'winter: lights after a prize',
      find: new RegExp(`${id}\\(${id}\\(\`Огоньков: \`\\)\\+${id}\\.wallet\\),`, 'g'),
      replace: () => '',
      done: new RegExp(`:\\[\\],${id}\\(${id}\\(\\),${id}\\(${id}\\(\`К ёлке\`\\)`)
    },
    {
      name: 'winter: trying a thing in the room',
      find: /`Посмотри, как это выглядит в комнате\. Огоньки пока у тебя\.`/g,
      replace: () => '`Посмотри, как это выглядит в комнате.`',
      done: /`Посмотри, как это выглядит в комнате\.`/
    },
    {
      name: 'winter: the fair hint',
      find: /`Помогай продавцам и получай огоньки\.`/g,
      replace: () => '`Помогай продавцам на ярмарке.`',
      done: /`Помогай продавцам на ярмарке\.`/
    },
    {
      name: 'winter: the history of lights',
      find: new RegExp(
        `(${id})\\((${id})\\(\`Огоньки\`\\),${id}\\(\\2\\(\`У тебя \`\\)\\+${id}\\.wallet\\),${id}\\(\\2\\(\`За задание дают \\{1\\} огоньков\\..*?\`(?:,[\\w$.]+)*\\)\\),`,
        'g'
      ),
      replace: (_, page, n) => `${page}(${n}(\`История\`),`,
      done: new RegExp(`\\(${id}\\(\`История\`\\),${id}\\(${id}\\(${id}\\(\`В лавку\`\\)`)
    },
    {
      name: 'winter: the name of the history',
      find: new RegExp(`history:(${id})\\(\`Огоньки\`\\)`, 'g'),
      replace: (_, n) => `history:${n}(\`История\`)`,
      done: new RegExp(`history:${id}\\(\`История\`\\)`)
    },
    {
      name: 'winter: an empty history',
      find: /`Заработать огоньки можно на ярмарке, в играх и за задания\.`/g,
      replace: () => '`Здесь пока пусто.`',
      done: /`Последние события по московскому времени`\):[\w$]+\(`Здесь пока пусто\.`\)/
    },
    {
      name: 'winter: the guide on lights',
      find: new RegExp(`\\{scene:\`lights\`,name:${id}\\(\`Получай огоньки и шары\`\\),to:\`lights\`\\},`, 'g'),
      replace: () => '',
      done: new RegExp(`\\(\`Помогай городу и играй\`\\),to:\`act\`\\},\\{scene:\`tree\``)
    },
    {
      name: 'winter: the guide page on lights',
      find: new RegExp(`\\{id:\`lights\`,title:${id}\\(\`Копи огоньки\`\\).*?lights:Math\\.min\\(\\.\\.\\.${id}\\)\\}\\]\\}\\},`, 'g'),
      replace: () => '',
      done: /scene:`balls`,controls:\[`act`\]\},\{id:`games`/
    },
    {
      name: 'winter: the guide on houses',
      find: new RegExp(
        `(${id})\\(\`Табличка «Продаётся» стоит во дворе, слева от куба\\. Любой дом стоит \\{1\\} огоньков\\.\`,60\\),\\1\\(\`Мебель купи в лавке на площади\\.`,
        'g'
      ),
      replace: (_, n) => `${n}(\`Табличка «Продаётся» стоит во дворе, слева от куба. Дом бесплатный.\`),${n}(\`Мебель бесплатно бери в лавке на площади.`,
      done: /слева от куба\. Дом бесплатный\./
    },
    {
      name: 'winter: the guide on quests',
      find: /`За задания ты получаешь огоньки и вещи для гардероба\./g,
      replace: () => '`За задания ты получаешь вещи для гардероба.',
      done: /`За задания ты получаешь вещи для гардероба\./
    }
  ]
}
