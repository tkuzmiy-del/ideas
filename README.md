# Беклог ідей

Застосунок для телефона: ідея, посилання або скрін одразу потрапляє в Notion Content Ideas.

- `docs/` – сам застосунок, його показує GitHub Pages (Settings → Pages → гілка `main`, папка `/docs`).
- `supabase/functions/ideas/` – функція Supabase, яка пише в Notion.

## Секрети
Лежать лише в Supabase (Edge Functions → Secrets), у цьому репозиторії їх немає і не має бути:
- `IDEAS_NOTION_TOKEN` – API-токен з'єднання Notion з доступом до Content Ideas;
- `IDEAS_APP_KEY` – ключ застосунку, від 16 символів. Його ж вводиш у застосунку і в швидкій команді.

Перевірка JWT для функції вимкнена, бо вона сама перевіряє `IDEAS_APP_KEY`.

## Запит для швидкої команди
`POST https://visnmwtjpreeaesgdcmz.supabase.co/functions/v1/ideas`, заголовок `x-app-key`, тіло JSON: `text` (обов'язково), `note`, `kind` (`topic` / `ref` / `both`), `fmt` (`reel` / `car` / `tg` / `st`).
