# Groq smart fallback — wersja testowa

Gałąź: `feature/groq-smart-fallback`

## Co robi

1. Najpierw klasyczny pipeline (Google/MyMemory + lokalny słownik).
2. Jeśli jest **zdanie-kontekst** albo gloss wygląda słabo → woła Groq (`openai/gpt-oss-120b`).
3. W popupie pojawia się badge **AI** + napis „Tłumaczenie doprecyzowane przez AI”.

Klucz API zostaje na serwerze (`GROQ_API_KEY`), nigdy w `VITE_*`.

## Lokalnie

W `.env.local`:

```env
VITE_GROQ_ENABLED=true
VITE_GROQ_ALWAYS=true
GROQ_API_KEY=gsk_twoj_klucz
```

Potem:

```bash
npm run dev
```

- `VITE_GROQ_ALWAYS=true` → AI prawie przy każdym słowie (łatwy test).
- bez `ALWAYS` → AI głównie gdy jest kontekst zdania / słaby gloss.

W konsoli DevTools: `[groq] used` / `[groq] skipped`.

## Vercel (Preview z gałęzi)

1. Push gałęzi `feature/groq-smart-fallback`.
2. W projekcie Vercel → Settings → Environment Variables (Preview):
   - `GROQ_API_KEY` = klucz z console.groq.com
   - `VITE_GROQ_ENABLED` = `true`
   - opcjonalnie `VITE_GROQ_ALWAYS` = `true`
3. Redeploy Preview.

`main` / Production zostają bez Groq, dopóki nie zmergujesz PR.

## Limity free

~1000 req/dzień, ~30/min. Przy teście osobistym zwykle wystarczy.
Przy 429 apka wraca do zwykłego tłumaczenia (bez crasha).
