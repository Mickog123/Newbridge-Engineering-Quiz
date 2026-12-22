# vendor/supabase.js (you add this file)

The app needs the **Supabase browser library** (`@supabase/supabase-js`, UMD build) saved here as
`docs/vendor/supabase.js`. It is **not included** because this project was prepared on a laptop where downloads
and external connections were not allowed, and the library must not be written from memory.

## How to add it (needs internet, once, on a machine where that is permitted)

1. Choose a version. Version 2 of the library is what the code is written for.
2. Download the UMD file and save it as `docs/vendor/supabase.js`:

   ```
   https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js
   ```

   (Pin an exact version such as `@2.x.y` for repeatable builds and note it in your README.)
3. Check the first lines of the file mention `supabase-js`, and that it defines `window.supabase.createClient`.
4. Commit it with the rest of `docs/`. Because it is served from your own GitHub Pages site, players' browsers do not
   load anything from a third-party CDN at quiz time.

Alternative (not recommended for a corporate event): replace the `vendor/supabase.js` script tag in `index.html` and
`host.html` with the CDN URL above. That makes every player's browser contact jsdelivr.net.

If the file is missing, the app shows a clear message instead of failing silently.
