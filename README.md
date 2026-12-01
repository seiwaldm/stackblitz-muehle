# Svelte + TS + Vite

This template should help get you started developing with Svelte and TypeScript in Vite.

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode).

## Need an official Svelte framework?

Check out [SvelteKit](https://github.com/sveltejs/kit#readme), which is also powered by Vite. Deploy anywhere with its serverless-first approach and adapt to various platforms, with out of the box support for TypeScript, SCSS, and Less, and easily-added support for mdsvex, GraphQL, PostCSS, Tailwind CSS, and more.

## Technical considerations

**Why use this over SvelteKit?**

- It brings its own routing solution which might not be preferable for some users.
- It is first and foremost a framework that just happens to use Vite under the hood, not a Vite app.

This template contains as little as possible to get started with Vite + TypeScript + Svelte, while taking into account the developer experience with regards to HMR and intellisense. It demonstrates capabilities on par with the other `create-vite` templates and is a good starting point for beginners dipping their toes into a Vite + Svelte project.

Should you later need the extended capabilities and extensibility provided by SvelteKit, the template has been structured similarly to SvelteKit so that it is easy to migrate.

**Why `global.d.ts` instead of `compilerOptions.types` inside `jsconfig.json` or `tsconfig.json`?**

Setting `compilerOptions.types` shuts out all other types not explicitly listed in the configuration. Using triple-slash references keeps the default TypeScript setting of accepting type information from the entire workspace, while also adding `svelte` and `vite/client` type information.

**Why include `.vscode/extensions.json`?**

Other templates indirectly recommend extensions via the README, but this file allows VS Code to prompt the user to install the recommended extension upon opening the project.

**Why enable `allowJs` in the TS template?**

While `allowJs: false` would indeed prevent the use of `.js` files in the project, it does not prevent the use of JavaScript syntax in `.svelte` files. In addition, it would force `checkJs: false`, bringing the worst of both worlds: not being able to guarantee the entire codebase is TypeScript, and also having worse typechecking for the existing JavaScript. In addition, there are valid use cases in which a mixed codebase may be relevant.

**Why is HMR not preserving my local component state?**

HMR state preservation comes with a number of gotchas! It has been disabled by default in both `svelte-hmr` and `@sveltejs/vite-plugin-svelte` due to its often surprising behavior. You can read the details [here](https://github.com/rixo/svelte-hmr#svelte-hmr).

If you have state that's important to retain within a component, consider creating an external store which would not be replaced by HMR.

```ts
// store.ts
// An extremely simple external store
import { writable } from 'svelte/store'
export default writable(0)
```

## Supabase multiplayer setup

The app keeps local play available and adds online play with GitHub sign-in,
invite games, quick matchmaking, server-validated moves, and live game updates.
The browser can read only games a signed-in player belongs to; game creation,
joining, and moves go through the `game-api` Edge Function.

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_PUBLISHABLE_KEY`
   to the project's publishable key from Supabase **Project Settings → API**.
   The project URL is already filled in. Never put a secret or service-role key
   in a `VITE_` variable.
2. In GitHub, create an OAuth App. Set its authorization callback URL to
   `https://ygporwtuqaighpvovond.supabase.co/auth/v1/callback`.
3. In Supabase **Authentication → Sign In / Providers**, enable GitHub and enter
   that OAuth App's client ID and secret. Add `http://localhost:5173/**` and
   your deployed app URL to the Auth redirect URL allow list.
4. Apply
   [`supabase/migrations/20261130082336_mills_multiplayer_backend.sql`](./supabase/migrations/20261130082336_mills_multiplayer_backend.sql)
   to the project using the Supabase SQL Editor.
5. Deploy the Edge Function from the repository root with the Supabase CLI:

   ```sh
   npx supabase functions deploy game-api --remote=ygporwtuqaighpvovond
   ```

   The function uses Supabase's `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
   `SUPABASE_SERVICE_ROLE_KEY` runtime secrets. The service-role key is only
   used inside the Edge Function.
6. Restart the Vite dev server and open **Online multiplayer**.

Quick match joins the oldest waiting public game or puts the player in the
queue. Invite games are private and joinable with their 8-character code.
Database row-level security limits Realtime game updates to the two players.
