# Развёртывание openitd

```
браузер ──HTTPS 443──▶ Caddy ──▶ /api, /uploads, /health ──▶ backend 127.0.0.1:3000 ──▶ PostgreSQL :5432
                         │                                         │
                         └──▶ остальное: файлы веб-клиента         └──▶ Redis :6379 ◀── Telegram-бот ◀──▶ Telegram
```

Наружу открыт только Caddy (порты 80 и 443). Backend, PostgreSQL и Redis слушают только localhost.
Бот не принимает входящих соединений: он сам опрашивает Telegram и берёт коды из Redis.

Вход: пользователь открывает бота и жмёт «Старт» (бот запоминает чат его ника) → на сайте вводит ник в
Telegram и пароль → backend кладёт код в Redis → бот присылает код в Telegram. Код нужен при регистрации,
при каждом входе (`LOGIN_CODE=true`) и при сбросе пароля.

## Где что настраивается

| Что | Где | Значение по умолчанию |
|---|---|---|
| домен сайта | `/etc/caddy/Caddyfile` (первая строка), `PUBLIC_URL` в `/opt/itd-backend/.env`, `SITE_URL` в `deploy/telegram-bot/.env` | `itd.example.com` |
| адрес и порт backend | `HOST` и `PORT` в `.env` **и** оба `reverse_proxy 127.0.0.1:3000` в Caddyfile — должны совпадать | `127.0.0.1:3000` |
| порты сайта | Caddy (или nginx, см. ниже): 80 (редирект на HTTPS) и 443 | — |
| PostgreSQL | `DATABASE_URL` в `.env` | `postgres://itd:ПАРОЛЬ@localhost:5432/itd` |
| Redis | `REDIS_URL` и `REDIS_PREFIX` в `.env` **и** в `deploy/telegram-bot/.env` — одинаковые | `redis://localhost:6379`, `itd:` |
| токен бота | `BOT_TOKEN` в `deploy/telegram-bot/.env` | — |
| ник бота | `TELEGRAM_BOT` в `.env` **и** `--telegram-bot` при сборке веб-клиента | `openitd_bot` |
| папка веб-клиента | `root` в Caddyfile | `/opt/itd-backend/deploy/frontend/dist` |
| администратор | `ADMIN_TELEGRAM`, `ADMIN_PASSWORD` в `.env` | — |
| код при каждом входе | `LOGIN_CODE` в `.env` | `true` |

Полный список настроек backend с комментариями — в [.env.example](../.env.example).

## Шаг 0. До сервера

1. **Сервер**: Ubuntu 24.04 или Debian 12, 1–2 vCPU, 2 ГБ RAM, 10+ ГБ диска. В файрволе провайдера
   откройте TCP 80 и 443 (и UDP 443 для HTTP/3).
2. **Домен**: A-запись (и AAAA, если есть IPv6) `itd.example.com → IP сервера`. Проверка:
   `ping itd.example.com` показывает IP сервера. Без этого Caddy не получит сертификат.
3. **Бот**: в [@BotFather](https://t.me/BotFather) `/newbot` → ник (например `openitd_bot`) → сохраните
   токен вида `123456789:AA...`.

Дальше все команды выполняются на сервере под пользователем с `sudo`.

## Шаг 1. Пакеты

```bash
sudo apt update
sudo apt install -y git curl unzip gnupg postgresql postgresql-contrib redis-server

# Caddy из официального репозитория (нужен 2.8+, в репозитории дистрибутива версия старее)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

# Bun и uv (для бота) в /usr/local/bin: эти пути прописаны в systemd-юнитах
curl -fsSL https://bun.sh/install | sudo BUN_INSTALL=/usr/local bash
curl -LsSf https://astral.sh/uv/install.sh | sudo env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
bun --version && uv --version

# Redis хранит привязки «ник → чат»: включите AOF, чтобы они переживали перезапуск
sudo sed -i 's/^appendonly no/appendonly yes/' /etc/redis/redis.conf
sudo systemctl restart redis-server
```

PostgreSQL и Redis после установки слушают только localhost — так и нужно.

## Шаг 2. Код

```bash
sudo useradd --system --create-home --home-dir /var/lib/itd --shell /usr/sbin/nologin itd
sudo git clone -b openitd https://github.com/itd-sdk/itd-backend /opt/itd-backend
sudo git clone https://github.com/itd-sdk/itd-frontend /opt/itd-frontend
sudo chown -R itd:itd /opt/itd-backend /opt/itd-frontend
cd /opt/itd-backend
sudo -u itd -H bun install --production --frozen-lockfile
```

Если репозитории приватные, используйте `https://<токен>@github.com/...` или SSH-ключ (deploy key).
Если в itd-frontend есть ветка `openitd`, можно клонировать её (`-b openitd`), результат сборки тот же.

## Шаг 3. База данных

```bash
DB_PASSWORD=$(openssl rand -hex 16); echo "пароль БД: $DB_PASSWORD"
sudo -u postgres psql -c "CREATE USER itd WITH PASSWORD '$DB_PASSWORD'"
sudo -u postgres psql -c "CREATE DATABASE itd OWNER itd"
sudo -u postgres psql -d itd -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"
openssl rand -hex 32   # это будет JWT_SECRET
```

## Шаг 4. Настройки backend

```bash
cd /opt/itd-backend
sudo -u itd cp .env.example .env
sudo chmod 600 .env
sudo -u itd nano .env
```

Измените эти строки (остальное можно оставить):

```ini
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
PUBLIC_URL=https://itd.example.com
TRUST_PROXY=true
DATABASE_URL=postgres://itd:ПАРОЛЬ_БД@localhost:5432/itd
REDIS_URL=redis://localhost:6379
REDIS_PREFIX=itd:
JWT_SECRET=результат_openssl_rand_-hex_32
COOKIE_SECURE=true
DEV_EXPOSE_OTP=false
TELEGRAM_BOT=openitd_bot
ADMIN_TELEGRAM=ваш_ник_в_telegram
ADMIN_PASSWORD=пароль_администратора_от_10_символов
```

Проверка: `cd /opt/itd-backend && sudo -u itd bash -c 'set -a; . ./.env; bun src/db/migrate.ts && bun src/db/seed.ts'`
должна напечатать `migrations applied` и `reference data seeded (admin ...)`.

## Шаг 5. Telegram-бот

```bash
cd /opt/itd-backend/deploy/telegram-bot
sudo -u itd -H uv sync --frozen        # .venv с версиями из uv.lock (нужен Python 3.11+, иначе uv скачает его сам)
sudo -u itd cp .env.example .env
sudo chmod 600 .env
sudo -u itd nano .env
```

```ini
BOT_TOKEN=123456789:AA...
REDIS_URL=redis://localhost:6379
REDIS_PREFIX=itd:
SITE_URL=https://itd.example.com
```

Как пользователи входят (только через Telegram, номеров телефонов нет):

- **Регистрация:** ник Telegram и пароль, код подтверждения приходит в бот (сначала `/start` в боте).
- **Вход:** ник Telegram и пароль; с `LOGIN_CODE=true` ещё и код из бота. Забытый пароль восстанавливается кодом
  из бота.
- **«Безопасность»** в настройках: «Telegram» (в оригинале «Почта») — сменить аккаунт Telegram: код на новый
  Telegram, затем пароль, код в текущий Telegram или ожидание 7 дней.

## Шаг 6. Веб-клиент

```bash
cd /opt/itd-backend
sudo -u itd -H bun deploy/frontend/build.ts --source /opt/itd-frontend --telegram-bot openitd_bot
```

Скрипт берёт из itd-frontend всё, что сохранил его парсер (`main.py`): JS/CSS из `raw/`, а страницу,
картинки, звуки, картинки реакций чатов, файлы CDN и иконки — из `static/`. С итд.com докачивается только то,
чего в itd-frontend нет. Затем убирает Sentry и трекеры и применяет правки openitd (`deploy/frontend/patches.ts`):
поле «Telegram» вместо e-mail, подсказки про бота, без капчи. Если правка не применилась (бандл изменился),
сборка остановится. Результат — `deploy/frontend/dist`, отчёт — `dist/build-info.json`.

Если в itd-frontend есть `static/`, сайт для сборки не нужен: добавьте `--offline`, и сборка не будет
обращаться к сети вовсе (в отчёте не должно быть предупреждений).

Без `static/` (старый снимок itd-frontend) недостающее качается с итд.com. Если часть картинок не скачалась
(`! N images/sounds could not be downloaded`), запустите сборку ещё раз: уже скачанные файлы берутся из прошлой
сборки; список — в `dist/build-info.json` (`missing`), файлы из `missing.notOnSite` отсутствуют и на самом
итд.com. Итд.com закрыт DDoS-Guard: если с сервера он не открывается, обновите itd-frontend на своём компьютере
(`uv run main.py`) и запушьте, либо соберите там и скопируйте
`rsync -a deploy/frontend/dist/ root@сервер:/opt/itd-backend/deploy/frontend/dist/`, затем
`sudo chown -R itd:itd /opt/itd-backend/deploy/frontend/dist`.

## Шаг 7. Запуск

```bash
sudo cp /opt/itd-backend/deploy/systemd/itd-backend.service /opt/itd-backend/deploy/systemd/itd-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now itd-backend itd-bot
systemctl status itd-backend itd-bot --no-pager
curl -s http://127.0.0.1:3000/health        # {"status":"ok","postgres":true,"redis":true}

sudo cp /opt/itd-backend/deploy/Caddyfile /etc/caddy/Caddyfile
sudo sed -i 's/itd.example.com/ВАШ.ДОМЕН/' /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

## Шаг 8. Проверка

1. `https://ВАШ.ДОМЕН/health` → `{"status":"ok",...}`; сертификат выдаётся за 10–60 секунд после reload.
2. В Telegram откройте бота, нажмите «Старт» — он ответит «Готово! Telegram @ник подключён».
3. На сайте «Создать аккаунт» → ник и пароль → код придёт в бота → онбординг.
4. Администратор: нажмите «Старт» в боте с аккаунта `ADMIN_TELEGRAM`, войдите с `ADMIN_PASSWORD`.

Логи: `journalctl -u itd-backend -f`, `journalctl -u itd-bot -f`, `journalctl -u caddy -f`.

| Симптом | Причина |
|---|---|
| сайт не открывается, в логе Caddy ошибки ACME | DNS ещё не указывает на сервер или закрыты 80/443 |
| 502 на `/api/...` | backend не запущен или `PORT` не совпадает с Caddyfile: `systemctl status itd-backend` |
| «Откройте Telegram-бота…» после «Старт» | разные `REDIS_URL`/`REDIS_PREFIX` у backend и бота, или бот не запущен |
| код не приходит | `journalctl -u itd-bot` — неверный `BOT_TOKEN` или пользователь заблокировал бота |
| после входа сразу выкидывает | `COOKIE_SECURE=true` при открытии сайта по http, или `PUBLIC_URL` не совпадает с доменом |

## nginx вместо Caddy

Caddy и nginx делают одно и то же (HTTPS, раздача сайта, прокси на backend) — нужен **один** из них,
оба занимают порты 80/443. Если nginx уже стоит на сервере, используйте его:

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx/itd.conf /etc/nginx/sites-available/itd
sudo nano /etc/nginx/sites-available/itd        # server_name и root (папка с собранным сайтом)
sudo ln -s /etc/nginx/sites-available/itd /etc/nginx/sites-enabled/itd
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ВАШ.ДОМЕН             # сертификат, HTTPS и редирект с http
```

Чаты работают через WebSocket (`/api/v1/messenger/ws`): в `itd.conf` для него отдельный `location` с
заголовками `Upgrade`/`Connection` — если nginx уже был настроен по старому конфигу, добавьте этот блок.
Caddy проксирует WebSocket сам.

Конфиги nginx: `/etc/nginx/nginx.conf` (общий), сайты — `/etc/nginx/sites-available/` (включаются ссылкой
в `sites-enabled/`) или `/etc/nginx/conf.d/*.conf`, логи — `/var/log/nginx/`. Сайт nginx читает от
пользователя `www-data`, поэтому собранный веб-клиент кладите в `/var/www/itd`, а не в домашнюю папку.

## Название, иконка и пины

**Название и иконка сайта** задаются при сборке веб-клиента (шаг 6):

```bash
bun deploy/frontend/build.ts --source ../itd-frontend --telegram-bot openitd_bot \
    --title "OpenITD" --icon ~/openitd-icon.png
```

Или один раз в `.env` (сборка читает его сама): `SITE_TITLE=OpenITD`, `SITE_ICON=/home/desi/openitd-icon.png`.
Иконка — `.png` (лучше квадратная, 512×512), `.svg`, `.ico` или `.webp`; меняются заголовок вкладки,
иконка вкладки и на экране «Домой», название в манифесте. Логотип внутри интерфейса — часть бандла, он не меняется.

**Правки стилей** — в `deploy/frontend/overrides.css`: сборка встраивает его в `index.html` после стилей веб-клиента
(свой файл: `--css путь` или `SITE_CSS`). Классы вида `.CmY2` — хэши этой версии бандла, после обновления
itd-frontend их стоит проверить.

**Пины** — значки возле имени. Веб-клиент рисует пин только по картинке (`url`), без неё пин не виден.
Всё делается из Swagger (`/api/swagger`, «Authorize» с токеном администратора, см. «Админка»):

1. Картинка: `POST /api/files/upload` (multipart, поле `file`) → в ответе `url` вида `/uploads/...`
   (или положите файл в любую папку, которую отдаёт nginx).
2. Пин: `POST /api/admin/pins` → `{"slug": "founder", "name": "Основатель", "description": "...", "url": "/uploads/..."}`;
   тот же запрос с существующим `slug` меняет пин. Список: `GET /api/admin/pins`.
3. Выдать: `POST /api/admin/users/<id или username>/pins` → `{"slug": "founder"}`; забрать:
   `DELETE /api/admin/users/<id или username>/pins/founder`.
4. Пользователь выбирает активный пин в настройках профиля.

**Список изменений** («Что нового» в меню) — тоже из Swagger с токеном администратора:

- добавить или изменить версию: `POST /api/admin/changelog` →
  `{"version": "1.2.0", "date": "5 октября", "changes": ["Добавили ивент", "Исправили уведомления"]}`
  (`date` можно не указывать — будет сегодняшняя; тот же `version` перезаписывает запись);
- удалить: `DELETE /api/admin/changelog/1.2.0`;
- посмотреть: `GET /api/platform/changelog` (сверху самая большая версия: 0.10.0 выше 0.9.1).

Демо-записей больше нет: список изначально пуст, удалённые записи не возвращаются после перезапуска.

Версия рядом с логотипом — самая большая `version` в списке (та, что в «Что нового» сверху); пересобирать
веб-клиент не нужно. Пока список не загрузился (или пуст), показывается последняя увиденная версия, при самом
первом открытии — версия из бандла (её можно задать при сборке: `--version 1.2.0` или `SITE_VERSION`).

## Вкладка «Ивент»: зимняя игра

Вкладка «Ивент» открывает «Зимний ИТД» — игру с официального сайта (`/newyear`). Игру сохраняет
itd-frontend (`events/newyear/play/`, вместе с зашифрованными пакетами ресурсов в `content/`), сборка
кладёт её в `newyear/play/` и переводит пакеты с CDN итд.com на свой сервер. Если пакетов нет, сборка
предупреждает: «packs are not in itd-frontend» — тогда запустите парсер itd-frontend ещё раз.

Сервер игры — в backend: `/newyear/api/*` (страница игры, дома, ёлки) и WebSocket `/newyear/ws` (город,
игроки, чат, снежки, рекорды мини-игр, рыбалка, поезд, костёр, бой в крепости, дуэты, дома на улице).
Огоньков в openitd нет: дом и мебель из лавки бесплатные, мелочи с ярмарки сразу лежат в кладовке. Сборка сама
убирает из игры цены, кошелёк и страницы про огоньки (в том числе в зашифрованных пакетах). Чего нет: ежедневных
заданий, гонок на санках вдвоём, обмена шарами и стеклодувной. Что нужно:

- `PUBLIC_URL` в `.env` — точный адрес сайта (`https://openitd.example.com`): веб-клиент открывает игру,
  только если ссылка портала равна `<адрес сайта>/newyear`;
- в nginx — блок `location = /newyear/ws` и `newyear/api` в регулярке блока backend (см. `deploy/nginx/itd.conf`),
  затем `sudo nginx -t && sudo systemctl reload nginx`; в Caddy — пути в `@backend` (см. `deploy/Caddyfile`).

Рекорды мини-игр (куранты, горка, ёлка, мандарины) сервер считает сам: переигрывает присланный лог нажатий
по seed кодом самой игры (`src/modules/winter/games/vendor/`, вырезан из бандла скриптом
`scripts/extract-winter-games.mjs`) и не принимает результат, если счёт клиента с ним не совпал или партия пришла быстрее, чем она идёт по логу
(от `gameStart` до отправки — не меньше 90% её времени). Когда в бандле
меняются мини-игры (у их таблиц растёт номер версии, сейчас `kurant-2`, `sled-2`, `tree-2`), код нужно вырезать
заново и проверить тестами (`tests/winter-games.test.ts`).

Админка игры (кнопка «Админка» в меню игры) открыта аккаунтам с ролью `admin`: погода, время, объявления,
поиск игроков, мут, бан, выгнать из комнаты, жалобы из чата.

После обновления backend примените миграции (`bun run db:migrate`): дома хранятся в таблице `winter_houses`.

Выключить игру: `WINTER_EVENT=false`. Тогда вкладка снова работает как портал: без него она показывает
«Нет активного ивента», а с `PORTAL_ACTIVE=true`, `PORTAL_URL=https://…` открывает ссылку в новой вкладке.

Блок `location ~ ^/public/events/` в конфиге nginx больше не нужен, его можно удалить.

## Скорость и Cloudflare

Сборка кладёт рядом с js/css/svg готовые `.gz` и `.br`: nginx отдаёт их сам (`gzip_static on` в
`deploy/nginx/itd.conf`), Caddy — через `precompressed br gzip`. Если nginx настраивали раньше, добавьте в
`server { … }` строку `gzip_static on;` и `text/javascript` в `gzip_types`, затем `sudo nginx -t && sudo systemctl reload nginx`.

Что медленно, видно в браузере: F12 → Network → обновить страницу (сначала проверьте, что сверху выбрано
«No throttling»: иначе DevTools сам замедляет запросы и ставит у них значок черепахи). Сравните со временем
ответа на самом сервере:

```bash
curl -s -o /dev/null -w '%{time_total}\n' http://127.0.0.1:9000/api/platform/changelog
```

Здесь должны быть миллисекунды. Если на сервере быстро, а в браузере каждый запрос идёт полсекунды и больше,
дело в сети между пользователем и сервером, а не в backend.

**HTTP/2.** Без него браузер грузит сотню файлов клиента по шесть штук за раз, и каждая пачка ждёт полный
круг до сервера. В блоке `server { listen …:443 ssl; … }` добавьте:

```nginx
http2 on;                                # nginx 1.25.1+; в старых: listen …:443 ssl http2;
ssl_session_cache shared:SSL:10m;        # повторные соединения без полного TLS-рукопожатия
ssl_session_timeout 1d;
```

Проверка: `curl -sI --http2 https://ваш-домен/ | head -1` должно показать `HTTP/2 200`.

**Пользователи из России и Cloudflare.** Российские провайдеры замедляют трафик к Cloudflare, поэтому через
его прокси сайт у них грузится очень долго или не открывается без VPN. Если аудитория в России, держите запись
DNS без проксирования (серое облако) и отдавайте сайт напрямую с сервера; ускорения тогда дают HTTP/2,
сжатие и сервер с хорошей связностью до России (в России или рядом).

**Cloudflare** (бесплатного тарифа хватает; для аудитории из России не подходит, см. выше):

1. Добавьте домен в Cloudflare и включите проксирование (оранжевое облако) у записи `openitd`.
2. SSL/TLS → режим **Full (strict)**: сертификат Let's Encrypt на сервере остаётся.
3. Caching → Cache Rules → правило «Eligible for cache» для `URI Path starts with /assets/` (и `/cdn/`),
   Edge TTL «Use cache-control header». Файлы там с хэшем в имени и `immutable`, их можно кэшировать вечно.
   `/api/*` и `index.html` не кэшируйте: у них `no-cache`, Cloudflare их и так не держит.
4. Speed → Optimization: включите Brotli (если есть), HTTP/3, Early Hints. **Rocket Loader не включайте** —
   он ломает модульные скрипты веб-клиента.
5. Обязательно — настоящие IP пользователей. Иначе backend видит у всех адрес Cloudflare, и лимиты запросов
   срабатывают на всех сразу. В nginx внутри `server { … }`:

   ```nginx
   # адреса Cloudflare: https://www.cloudflare.com/ips/
   set_real_ip_from 173.245.48.0/20;
   set_real_ip_from 103.21.244.0/22;
   set_real_ip_from 103.22.200.0/22;
   set_real_ip_from 103.31.4.0/22;
   set_real_ip_from 141.101.64.0/18;
   set_real_ip_from 108.162.192.0/18;
   set_real_ip_from 190.93.240.0/20;
   set_real_ip_from 188.114.96.0/20;
   set_real_ip_from 197.234.240.0/22;
   set_real_ip_from 198.41.128.0/17;
   set_real_ip_from 162.158.0.0/15;
   set_real_ip_from 104.16.0.0/13;
   set_real_ip_from 104.24.0.0/14;
   set_real_ip_from 172.64.0.0/13;
   set_real_ip_from 131.0.72.0/22;
   set_real_ip_from 2400:cb00::/32;
   set_real_ip_from 2606:4700::/32;
   set_real_ip_from 2803:f800::/32;
   set_real_ip_from 2405:b500::/32;
   set_real_ip_from 2405:8100::/32;
   set_real_ip_from 2a06:98c0::/29;
   set_real_ip_from 2c0f:f248::/32;
   real_ip_header CF-Connecting-IP;
   ```

   `$remote_addr`, который nginx передаёт backend, станет адресом пользователя. Список адресов Cloudflare
   иногда меняется — сверяйтесь со страницей по ссылке.

Ограничения бесплатного Cloudflare: файл больше **100 МБ** не загрузится (видео до 200 МБ — только в обход
Cloudflare или уменьшите `MAX_VIDEO_SIZE_MB`); соединение без данных рвётся через 100 секунд — поток
уведомлений шлёт ping каждые 15 секунд, так что ему это не мешает.

## Обновление

```bash
cd /opt/itd-backend
sudo -u itd git pull
sudo -u itd -H bun install --production --frozen-lockfile
sudo -u itd -H uv sync --frozen --project deploy/telegram-bot
sudo systemctl restart itd-backend itd-bot
```

Миграции применяются при старте backend. Веб-клиент: `cd /opt/itd-frontend && sudo -u itd git pull`,
затем команда из шага 6; файлы подменяются в конце сборки, перезапускать Caddy не нужно.

## Ветка openitd в itd-frontend

Правки веб-клиента хранятся в `deploy/frontend/patches.ts` и применяются при сборке, поэтому
подходит и `main` itd-frontend. Чтобы правки были видны и в самом itd-frontend (в `raw/` и `decompiled/`):

```bash
cd itd-frontend
git checkout -b openitd          # позже: git checkout openitd && git merge -X theirs main
bun ../itd-backend/deploy/frontend/patch-source.ts --source .
git commit -am "openitd: Telegram sign-in, no captcha" && git push -u origin openitd
```

Повторный запуск безопасен: уже применённые правки пропускаются.

## Локальный запуск (для проверки на своём компьютере)

Нужны Bun, PostgreSQL с `pg_trgm` и Redis.

```bash
cd itd-backend
bun install
cp .env.example .env            # DEV_EXPOSE_OTP=true: код приходит прямо в ответе API и в лог
bun run db:migrate && bun run db:seed
bun run dev                     # backend на http://localhost:3000, Swagger: /api/swagger

bun deploy/frontend/build.ts --source ../itd-frontend
BACKEND_URL=http://localhost:3000 PORT=8080 bun deploy/frontend/serve.ts   # сайт: http://localhost:8080
```

Без бота «нажмите Старт» вручную: `redis-cli hset itd:tg:chats ваш_ник 1`, код смотрите в логе backend
(`telegram message queued`). С ботом: заполните `deploy/telegram-bot/.env` и запустите
`cd deploy/telegram-bot && set -a && . ./.env && set +a && uv run bot.py`.

## Резервные копии

```bash
sudo -u postgres pg_dump itd | gzip > itd-$(date +%F).sql.gz        # база
sudo tar czf uploads-$(date +%F).tgz -C /opt/itd-backend uploads    # загруженные файлы
```

Восстановление базы: `gunzip -c itd-ДАТА.sql.gz | sudo -u postgres psql itd`.

## Ограничения

- магазин убран из веб-клиента (это фрейм с магазином самого ИТД); «Статус серверов» ведёт на статус.итд.com;
- подписки «НУКСТА» нет: видео и аватарки-картинки доступны всем, кнопки подписки убраны из веб-клиента;
- картинки эмодзи веб-клиент берёт с cdn.jsdelivr.net (как и оригинал);
- если itd-frontend отстанет от сайта и API поменяется, клиент и backend могут разойтись — обновите
  itd-frontend и пересоберите.

Веб-клиент, название и символика ИТД принадлежат их правообладателю; для публичного проекта
стоит заменить брендинг.
